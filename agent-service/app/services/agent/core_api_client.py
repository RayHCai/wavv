"""Thin HTTP client for the wavv core-api agent-task callback endpoints.

The agent runtime uses this client to:

  1. Push incremental progress events while a task is running
     (POST /api/v1/agent-tasks/:id/stream-events).
  2. Submit the final structured response when the task finishes
     (POST /api/v1/agent-tasks/:id/response).
  3. Optionally update the task status mid-run
     (PATCH /api/v1/agent-tasks/:id/status).

Authentication uses the per-task scoped token issued by core-api when the
agent task was created.  The orchestrator forwards that token to the agent
runtime via ``TaskRequest.auth_token`` and we use it as a bearer token here.

The client is intentionally best-effort: network failures are logged and
swallowed for stream events so an unreachable core-api never crashes a
running agent.  The final response submission retries transient failures
(timeouts, connection errors, 429/5xx) before giving up.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from typing import Any

import httpx

logger = logging.getLogger(__name__)


class TaskCancelledError(Exception):
    """Raised when core-api rejects a request with 401 (token revoked).

    This signals that the user has stopped the agent run and the worker
    should abort immediately rather than continuing to burn LLM tokens.
    """


# Back-compat alias so existing imports keep working during migration.
TaskCancelledException = TaskCancelledError


# Valid event names accepted by core-api `/stream-events` endpoint.
# See core-api/src/controllers/agent-task.controller.ts → VALID_STREAM_EVENTS.
VALID_STREAM_EVENTS: frozenset[str] = frozenset(
    {
        'thinking',
        'reasoning',
        'tool_use',
        'tool_result',
        'content_delta',
        'done',
        'error',
    }
)

# HTTP status codes >= this value are treated as errors.
HTTP_ERROR_THRESHOLD = 400
# 401 Unauthorized — used to detect revoked agent tokens.
_HTTP_UNAUTHORIZED = 401
# S3 PUTs should return 200; anything >= 300 is an error.
S3_ERROR_THRESHOLD = 300

# Default long-poll window for HIL await calls. Must stay below the LB / proxy
# timeout (typically 60s on most managed deployments).
HIL_AWAIT_POLL_SECONDS = 25.0

# Retry configuration for critical calls (submit_response, update_status).
_MAX_RETRIES = 3
_RETRY_INITIAL_DELAY = 1.0
_RETRY_MAX_DELAY = 8.0
_RETRYABLE_STATUSES = (429, 500, 502, 503, 504)


class CoreAPIClient:
    """HTTP client for core-api agent-task callbacks.

    Uses a persistent ``httpx.Client`` for TCP connection reuse across
    requests.  The client is created lazily on first use and is safe for
    Celery prefork mode (each worker process gets its own instance
    post-fork).  ``httpx.Client`` itself is **not** thread-safe, so avoid
    sharing the same ``CoreAPIClient`` across threads without external
    synchronisation.
    """

    def __init__(
        self,
        base_url: str | None = None,
        timeout_seconds: float | None = None,
    ) -> None:
        self._base_url = (base_url or '').rstrip('/')
        self._timeout = timeout_seconds if timeout_seconds is not None else 10.0
        self._client: httpx.Client | None = None
        self._lock = threading.Lock()

    # ------------------------------------------------------------------
    # Connection management
    # ------------------------------------------------------------------

    def _get_client(self) -> httpx.Client:
        """Return the persistent httpx.Client, creating it lazily."""
        if self._client is None:
            with self._lock:
                if self._client is None:  # double-check after acquiring lock
                    self._client = httpx.Client(timeout=self._timeout)
        return self._client

    def close(self) -> None:
        """Close the underlying httpx.Client and release TCP connections."""
        with self._lock:
            if self._client is not None:
                self._client.close()
                self._client = None

    @property
    def is_configured(self) -> bool:
        """Whether a base URL is set; if False all calls become no-ops."""
        return bool(self._base_url)

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _headers(self, auth_token: str) -> dict[str, str]:
        return {
            'Authorization': f'Bearer {auth_token}',
            'Content-Type': 'application/json',
        }

    def _url(self, agent_task_id: str, suffix: str) -> str:
        return f'{self._base_url}/api/v1/agent-tasks/{agent_task_id}{suffix}'

    def _request_with_retry(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        json: dict[str, Any] | None = None,
        max_retries: int = _MAX_RETRIES,
        timeout: float | None = None,
    ) -> httpx.Response:
        """Execute an HTTP request with retry on transient failures.

        Retries on timeout, connection errors, and 429/5xx status codes.
        Raises the last exception if all attempts fail.
        """
        client = self._get_client()
        req_timeout = timeout or self._timeout
        last_exc: Exception | None = None

        for attempt in range(max_retries + 1):
            try:
                resp = client.request(
                    method,
                    url,
                    headers=headers,
                    json=json,
                    timeout=req_timeout,
                )
            except (httpx.TimeoutException, httpx.ConnectError) as exc:
                last_exc = exc
                if attempt < max_retries:
                    delay = min(_RETRY_INITIAL_DELAY * (2**attempt), _RETRY_MAX_DELAY)
                    logger.warning(
                        'CoreAPIClient: %s %s failed (%s), retrying in %.1fs (%d/%d)',
                        method,
                        url,
                        type(exc).__name__,
                        delay,
                        attempt + 1,
                        max_retries,
                    )
                    time.sleep(delay)
                    continue
                raise
            else:
                if resp.status_code in _RETRYABLE_STATUSES and attempt < max_retries:
                    delay = min(_RETRY_INITIAL_DELAY * (2**attempt), _RETRY_MAX_DELAY)
                    logger.warning(
                        'CoreAPIClient: %s %s returned %d, retrying in %.1fs (%d/%d)',
                        method,
                        url,
                        resp.status_code,
                        delay,
                        attempt + 1,
                        max_retries,
                    )
                    time.sleep(delay)
                    continue
                return resp

        # Should be unreachable, but satisfy type checker
        raise last_exc  # type: ignore[misc]

    # ------------------------------------------------------------------
    # Stream events (best-effort)
    # ------------------------------------------------------------------

    def push_stream_event(
        self,
        agent_task_id: str,
        auth_token: str,
        event: str,
        data: Any,
        event_id: str | None = None,
    ) -> None:
        """Push a single SSE event to core-api.

        Best-effort: failures are logged but not raised.  ``event`` must be
        one of ``VALID_STREAM_EVENTS``; unknown events are dropped with a
        warning so a typo here cannot trigger a 400 from the server.

        ``event_id`` is a client-generated UUID used by core-api to
        deduplicate retries. If omitted we allocate a fresh UUID4 per
        call; retry logic should thread the same id through so the
        server-side dedupe on ``(agentTaskId, eventId)`` can take effect.
        """
        if not self.is_configured:
            return
        if event not in VALID_STREAM_EVENTS:
            logger.warning(
                'CoreAPIClient: dropping unknown stream event %r (valid: %s)',
                event,
                sorted(VALID_STREAM_EVENTS),
            )
            return

        url = self._url(agent_task_id, '/stream-events')
        payload = {
            'event': event,
            'eventId': event_id or str(uuid.uuid4()),
            'data': data,
        }
        resp = None
        try:
            client = self._get_client()
            resp = client.post(
                url,
                headers=self._headers(auth_token),
                json=payload,
            )
        except httpx.HTTPError as exc:
            logger.debug(
                'CoreAPIClient: failed to push stream event %s for task %s: %s',
                event,
                agent_task_id,
                exc,
            )
            return

        if resp.status_code >= HTTP_ERROR_THRESHOLD:
            logger.warning(
                'CoreAPIClient: stream event %s rejected (status=%d, body=%s)',
                event,
                resp.status_code,
                resp.text[:200],
            )
            if resp.status_code == _HTTP_UNAUTHORIZED:
                msg = f'Agent token revoked (task {agent_task_id})'
                raise TaskCancelledError(msg)

    # ------------------------------------------------------------------
    # Final response submission
    # ------------------------------------------------------------------

    def submit_response(
        self,
        agent_task_id: str,
        auth_token: str,
        output: str,
        reasoning_steps: Any | None = None,
        citations: list[dict[str, Any]] | None = None,
    ) -> bool:
        """Submit the agent's final response to core-api.

        Returns True on success, False on failure.  Transient errors
        (timeouts, connection failures, 429/5xx) are retried with
        exponential backoff before giving up.
        """
        if not self.is_configured:
            logger.info(
                'CoreAPIClient: CORE_API_BASE_URL not set — skipping submit_response for %s',
                agent_task_id,
            )
            return False

        url = self._url(agent_task_id, '/response')
        body: dict[str, Any] = {'output': output}
        if reasoning_steps is not None:
            body['reasoning_steps'] = reasoning_steps
        if citations:
            body['citations'] = citations

        try:
            resp = self._request_with_retry(
                'POST',
                url,
                headers=self._headers(auth_token),
                json=body,
            )
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: submit_response failed for %s after retries: %s',
                agent_task_id,
                exc,
            )
            return False
        else:
            if resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: submit_response rejected (status=%d, body=%s)',
                    resp.status_code,
                    resp.text[:300],
                )
                return False
            return True

    # ------------------------------------------------------------------
    # Human-In-the-Loop (HIL) — pause until the user replies
    # ------------------------------------------------------------------

    def request_human_input(  # noqa: PLR0911
        self,
        agent_task_id: str,
        auth_token: str,
        question: str,
        options: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        timeout_seconds: float = 300.0,
        poll_seconds: float = HIL_AWAIT_POLL_SECONDS,
    ) -> dict[str, Any]:
        """Register a HIL prompt and block until the user responds.

        Posts the prompt, then long-polls the await endpoint until either the
        user submits a reply or ``timeout_seconds`` elapses.  Returns a dict
        of the form::

            {
                'status': 'resolved'|'timeout'|'error',
                'requestId': str,
                'response': str,            # only when status == 'resolved'
                'respondedBy': str,         # only when status == 'resolved'
                'respondedAt': str,         # only when status == 'resolved'
                'error': str,               # only when status == 'error'
            }

        Best-effort: if core-api is not configured the call returns
        ``{'status': 'error', 'error': 'core_api_not_configured'}`` immediately.
        """
        if not self.is_configured:
            return {
                'status': 'error',
                'error': 'core_api_not_configured',
                'requestId': '',
            }

        # ---- 1. Register the request --------------------------------------
        register_url = self._url(agent_task_id, '/hil-requests')
        register_body: dict[str, Any] = {'question': question}
        if options:
            register_body['options'] = list(options)
        if metadata:
            register_body['metadata'] = metadata

        try:
            client = self._get_client()
            resp = client.post(
                register_url,
                headers=self._headers(auth_token),
                json=register_body,
            )
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: HIL register failed for %s: %s',
                agent_task_id,
                exc,
            )
            return {
                'status': 'error',
                'error': f'register_failed: {exc}',
                'requestId': '',
            }

        if resp.status_code >= HTTP_ERROR_THRESHOLD:
            logger.warning(
                'CoreAPIClient: HIL register rejected (status=%d, body=%s)',
                resp.status_code,
                resp.text[:200],
            )
            return {
                'status': 'error',
                'error': f'register_rejected_{resp.status_code}',
                'requestId': '',
            }

        try:
            payload = resp.json()
            request_id = (payload.get('data') or {}).get('requestId') or ''
        except Exception:
            return {
                'status': 'error',
                'error': 'register_invalid_response',
                'requestId': '',
            }

        if not request_id:
            return {
                'status': 'error',
                'error': 'no_request_id',
                'requestId': '',
            }

        # ---- 2. Long-poll the await endpoint ------------------------------
        await_url = self._url(agent_task_id, f'/hil-requests/{request_id}/await')
        # Each poll's HTTP timeout = poll window + a small grace buffer so
        # the server-side long-poll has time to finish before the client
        # gives up on the connection.
        poll_http_timeout = poll_seconds + 5.0
        poll_ms = int(poll_seconds * 1000)
        deadline = timeout_seconds if timeout_seconds and timeout_seconds > 0 else 0

        started = time.monotonic()
        while True:
            elapsed = time.monotonic() - started
            if deadline and elapsed >= deadline:
                return {
                    'status': 'timeout',
                    'requestId': request_id,
                }

            try:
                client = self._get_client()
                poll_resp = client.get(
                    await_url,
                    headers=self._headers(auth_token),
                    params={'timeoutMs': str(poll_ms)},
                    timeout=poll_http_timeout,
                )
            except httpx.HTTPError as exc:
                logger.warning(
                    'CoreAPIClient: HIL poll error for %s/%s: %s',
                    agent_task_id,
                    request_id,
                    exc,
                )
                # Brief backoff then continue — transient network errors
                # should not abandon a paused agent.
                time.sleep(min(2.0, max(0.1, poll_seconds / 10)))
                continue

            if poll_resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: HIL poll rejected (status=%d, body=%s)',
                    poll_resp.status_code,
                    poll_resp.text[:200],
                )
                return {
                    'status': 'error',
                    'error': f'poll_rejected_{poll_resp.status_code}',
                    'requestId': request_id,
                }

            try:
                data = (poll_resp.json() or {}).get('data') or {}
            except Exception:
                return {
                    'status': 'error',
                    'error': 'poll_invalid_response',
                    'requestId': request_id,
                }

            if data.get('status') == 'resolved':
                return {
                    'status': 'resolved',
                    'requestId': data.get('requestId') or request_id,
                    'response': data.get('response', ''),
                    'respondedBy': data.get('respondedBy', ''),
                    'respondedAt': data.get('respondedAt', ''),
                }
            # status == 'pending' → loop and poll again

    # ------------------------------------------------------------------
    # Conversation context (multi-turn chat)
    # ------------------------------------------------------------------

    def fetch_conversation_context(
        self,
        agent_task_id: str,
        auth_token: str,
    ) -> list[dict[str, str]]:
        """Fetch prior conversation turns for multi-turn chat context.

        Returns a list of ``{"prompt": str, "response": str}`` dicts ordered
        chronologically.  Returns ``[]`` on failure or when the task has no
        conversation.
        """
        if not self.is_configured:
            return []

        url = self._url(agent_task_id, '/conversation-context')
        try:
            client = self._get_client()
            resp = client.get(url, headers=self._headers(auth_token))
            if resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: conversation-context rejected (status=%d)',
                    resp.status_code,
                )
                return []
            data = resp.json()
            return (data.get('data') or {}).get('turns') or []
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: fetch_conversation_context failed for %s: %s',
                agent_task_id,
                exc,
            )
            return []

    # ------------------------------------------------------------------
    # Agent document output
    # ------------------------------------------------------------------

    def request_document_upload(
        self,
        auth_token: str,
        filename: str,
        mime_type: str = 'application/octet-stream',
        filesize: int = 0,
    ) -> dict[str, Any]:
        """Request a signed S3 upload URL for an agent-produced document.

        Returns dict with ``documentId``, ``uploadUrl``, ``s3Key`` on success,
        or empty dict on failure.
        """
        if not self.is_configured:
            return {}

        url = f'{self._base_url}/api/v1/documents/agent-upload'
        body = {
            'filename': filename,
            'mimeType': mime_type,
            'filesize': filesize,
        }
        try:
            client = self._get_client()
            resp = client.post(
                url,
                headers=self._headers(auth_token),
                json=body,
            )
            if resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: request_document_upload rejected (status=%d, body=%s)',
                    resp.status_code,
                    resp.text[:200],
                )
                return {}
            data = resp.json()
            return data.get('data') or {}
        except httpx.HTTPError as exc:
            logger.warning('CoreAPIClient: request_document_upload failed: %s', exc)
            return {}

    def confirm_document_upload(
        self,
        auth_token: str,
        document_id: str,
        filesize: int | None = None,
        mime_type: str | None = None,
        file_hash: str | None = None,
    ) -> bool:
        """Confirm that an agent document was successfully uploaded to S3.

        Transitions the document from UPLOADING to READY.
        """
        if not self.is_configured:
            return False

        url = f'{self._base_url}/api/v1/documents/{document_id}/agent-confirm'
        body: dict[str, Any] = {}
        if filesize is not None:
            body['filesize'] = filesize
        if mime_type is not None:
            body['mimeType'] = mime_type
        if file_hash is not None:
            body['fileHash'] = file_hash

        try:
            client = self._get_client()
            resp = client.post(
                url,
                headers=self._headers(auth_token),
                json=body,
            )
            if resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: confirm_document_upload rejected (status=%d)',
                    resp.status_code,
                )
                return False
        except httpx.HTTPError as exc:
            logger.warning('CoreAPIClient: confirm_document_upload failed: %s', exc)
            return False
        else:
            return True

    @staticmethod
    def upload_file_to_s3(
        upload_url: str,
        file_path: str,
        content_type: str = 'application/octet-stream',
    ) -> bool:
        """PUT a local file to a signed S3 URL.

        This is a direct S3 call (not through core-api).
        """
        from pathlib import Path

        file_bytes = Path(file_path).read_bytes()
        try:
            with httpx.Client(timeout=120.0) as client:
                resp = client.put(
                    upload_url,
                    content=file_bytes,
                    headers={'Content-Type': content_type},
                )
            if resp.status_code >= S3_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: S3 upload failed (status=%d)',
                    resp.status_code,
                )
                return False
        except httpx.HTTPError as exc:
            logger.warning('CoreAPIClient: S3 upload failed: %s', exc)
            return False
        else:
            return True

    # ------------------------------------------------------------------
    # Status updates
    # ------------------------------------------------------------------

    def update_status(
        self,
        agent_task_id: str,
        auth_token: str,
        status: str,
    ) -> bool:
        """PATCH the agent task status (only IN_PROGRESS or FAILED are valid).

        Retries transient failures with exponential backoff.
        """
        if not self.is_configured:
            return False
        valid = {'IN_PROGRESS', 'FAILED'}
        if status not in valid:
            logger.warning(
                'CoreAPIClient: invalid status %r (valid: %s)', status, valid
            )
            return False

        url = self._url(agent_task_id, '/status')
        try:
            resp = self._request_with_retry(
                'PATCH',
                url,
                headers=self._headers(auth_token),
                json={'status': status},
            )
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: update_status failed for %s after retries: %s',
                agent_task_id,
                exc,
            )
            return False
        else:
            if resp.status_code >= HTTP_ERROR_THRESHOLD:
                logger.warning(
                    'CoreAPIClient: update_status rejected (status=%d, body=%s)',
                    resp.status_code,
                    resp.text[:200],
                )
                return False
            return True


# ---------------------------------------------------------------------------
# Module-level singleton + helper
# ---------------------------------------------------------------------------

_default_client: CoreAPIClient | None = None


def get_core_api_client() -> CoreAPIClient:
    """Return the process-wide CoreAPIClient (constructed lazily)."""
    global _default_client  # noqa: PLW0603
    if _default_client is None:
        from app.core.config import settings

        _default_client = CoreAPIClient(
            base_url=settings.CORE_API_BASE_URL,
            timeout_seconds=float(settings.CORE_API_TIMEOUT),
        )
    return _default_client
