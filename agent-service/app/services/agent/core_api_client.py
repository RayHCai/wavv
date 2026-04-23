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
running agent.  The final response submission propagates errors so the
caller can react (the lifecycle wraps it in a try/except).
"""

from __future__ import annotations

import logging
import os
import uuid
from typing import Any

import httpx

logger = logging.getLogger(__name__)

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
# S3 PUTs should return 200; anything >= 300 is an error.
S3_ERROR_THRESHOLD = 300

# Default long-poll window for HIL await calls. Must stay below the LB / proxy
# timeout (typically 60s on most managed deployments).
HIL_AWAIT_POLL_SECONDS = 25.0


class CoreAPIClient:
    """HTTP client for core-api agent-task callbacks."""

    def __init__(
        self,
        base_url: str | None = None,
        timeout_seconds: float = 10.0,
    ) -> None:
        self._base_url = (
            base_url
            or os.getenv('CORE_API_URL')
            or os.getenv('CORE_API_BASE_URL')
            or ''
        ).rstrip('/')
        self._timeout = timeout_seconds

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
        try:
            with httpx.Client(timeout=self._timeout) as client:
                resp = client.post(
                    url,
                    headers=self._headers(auth_token),
                    json=payload,
                )
                if resp.status_code >= HTTP_ERROR_THRESHOLD:
                    logger.warning(
                        'CoreAPIClient: stream event %s rejected (status=%d, body=%s)',
                        event,
                        resp.status_code,
                        resp.text[:200],
                    )
        except httpx.HTTPError as exc:
            logger.debug(
                'CoreAPIClient: failed to push stream event %s for task %s: %s',
                event,
                agent_task_id,
                exc,
            )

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

        Returns True on success, False on failure.  Errors are logged but
        not raised so the agent runtime can complete its lifecycle (Redis
        result write, tracer finalize) regardless of network state.
        """
        if not self.is_configured:
            logger.info(
                'CoreAPIClient: CORE_API_URL not set — skipping submit_response for %s',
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
            with httpx.Client(timeout=self._timeout) as client:
                resp = client.post(
                    url,
                    headers=self._headers(auth_token),
                    json=body,
                )
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: submit_response failed for %s: %s',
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
            with httpx.Client(timeout=self._timeout) as client:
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

        import time as _time

        started = _time.monotonic()
        while True:
            elapsed = _time.monotonic() - started
            if deadline and elapsed >= deadline:
                return {
                    'status': 'timeout',
                    'requestId': request_id,
                }

            try:
                with httpx.Client(timeout=poll_http_timeout) as client:
                    poll_resp = client.get(
                        await_url,
                        headers=self._headers(auth_token),
                        params={'timeoutMs': str(poll_ms)},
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
                _time.sleep(min(2.0, max(0.1, poll_seconds / 10)))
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
            with httpx.Client(timeout=self._timeout) as client:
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
            with httpx.Client(timeout=self._timeout) as client:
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
            with httpx.Client(timeout=self._timeout) as client:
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
        """PATCH the agent task status (only IN_PROGRESS or FAILED are valid)."""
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
            with httpx.Client(timeout=self._timeout) as client:
                resp = client.patch(
                    url,
                    headers=self._headers(auth_token),
                    json={'status': status},
                )
        except httpx.HTTPError as exc:
            logger.warning(
                'CoreAPIClient: update_status failed for %s: %s',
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
        _default_client = CoreAPIClient()
    return _default_client
