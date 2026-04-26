"""HTTP client for communicating with the WAVV core-api."""

import asyncio
import logging
from typing import Any

import httpx

from app.auth import agent_auth_token
from app.settings import settings

logger = logging.getLogger(__name__)

_SERVICE_UNAVAILABLE = 503


class CoreAPIError(Exception):
    """Raised when a core-api call fails with a clear, MCP-friendly message."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        self.status_code = status_code
        super().__init__(message)


class CoreAPIClient:
    """Wraps core-api HTTP calls, forwarding the per-request agent token.

    A single shared ``httpx.AsyncClient`` is used for connection pooling.
    Auth headers are injected per-request from the ``agent_auth_token``
    ContextVar set by :class:`AgentAuthMiddleware`.
    """

    def __init__(self) -> None:
        # Trailing slash is required so that httpx merges relative paths
        # correctly (RFC 3986).  Without it, paths like "retrieve/internal"
        # resolve relative to the *parent* of the last segment.
        self._base_url = settings.CORE_API_BASE_URL.rstrip('/') + '/'
        self._timeout = 60.0
        self._http: httpx.AsyncClient | None = None

    @property
    def _client(self) -> httpx.AsyncClient:
        """Lazily create (or recreate) a shared connection-pooled client."""
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout,
            )
        return self._http

    def _auth_headers(self) -> dict[str, str]:
        """Return per-request auth headers from the current ContextVar."""
        try:
            token = agent_auth_token.get()
        except LookupError:
            msg = (
                'No agent auth token in request context. '
                'Ensure AgentAuthMiddleware runs before any tool handler.'
            )
            raise CoreAPIError(msg) from None
        return {
            'Authorization': f'Bearer {token}',
            'Content-Type': 'application/json',
        }

    async def _request(
        self, method: str, path: str, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        headers = self._auth_headers()
        max_attempts = 2  # 1 initial + 1 retry on 503

        for attempt in range(max_attempts):
            try:
                r = await self._client.request(method, path, json=body, headers=headers)

                # Retry once on 503 (shard warming up) with Retry-After
                if r.status_code == _SERVICE_UNAVAILABLE and attempt < max_attempts - 1:
                    retry_after = min(int(r.headers.get('Retry-After', '15')), 30)
                    logger.warning(
                        'Core API returned 503, retrying in %ds: %s %s',
                        retry_after,
                        method,
                        path,
                    )
                    await asyncio.sleep(retry_after)
                    continue

                r.raise_for_status()
                return r.json()
            except httpx.HTTPStatusError as exc:
                msg = (
                    f'Core API returned {exc.response.status_code} for {method} {path}: '
                    f'{exc.response.text}'
                )
                raise CoreAPIError(msg, status_code=exc.response.status_code) from exc
            except httpx.RequestError as exc:
                # httpcore often creates ConnectError() without a message,
                # so str(exc) is empty.  Log the full cause chain to diagnose.
                cause = exc.__cause__
                logger.exception(
                    'Core API request failed: method=%s path=%s '
                    'exc_type=%s cause_type=%s cause=%r '
                    'resolved_url=%s',
                    method,
                    path,
                    type(exc).__name__,
                    type(cause).__name__ if cause else None,
                    str(cause) if cause else None,
                    str(exc.request.url) if exc.request else 'unknown',
                )
                detail = (
                    str(cause)
                    if cause and str(cause)
                    else str(exc) or type(exc).__name__
                )
                msg = f'Failed to reach core API at {method} {path}: {detail}'
                raise CoreAPIError(msg) from exc

        # Should not be reached, but satisfy type checker
        msg = f'Exhausted retries for {method} {path}'
        raise CoreAPIError(msg)

    async def _get(self, path: str) -> dict[str, Any]:
        return await self._request('GET', path)

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._request('POST', path, body)

    # ── Documents ───────────────────────────────────────────────────────

    async def get_document(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'documents/{document_id}')

    async def get_document_download_url(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'documents/{document_id}/download-url')

    async def get_ocr_download_url(
        self, s3_key: str, expires_in: int = 3600
    ) -> dict[str, Any]:
        return await self._post(
            'documents/ocr-download-url',
            {'s3Key': s3_key, 'expiresIn': expires_in},
        )

    async def get_document_ocr_download_url(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'documents/{document_id}/ocr-download-url')

    # ── Agent Document Output ────────────────────────────────────────────

    async def agent_upload_document(
        self,
        filename: str,
        mime_type: str = 'application/octet-stream',
        filesize: int = 0,
    ) -> dict[str, Any]:
        """Request a signed S3 upload URL for an agent output document."""
        return await self._post(
            'documents/agent-upload',
            {'filename': filename, 'mimeType': mime_type, 'filesize': filesize},
        )

    async def agent_confirm_upload(
        self,
        document_id: str,
        filesize: int | None = None,
        mime_type: str | None = None,
        file_hash: str | None = None,
    ) -> dict[str, Any]:
        """Confirm agent document upload is complete (UPLOADING → READY)."""
        body: dict[str, Any] = {}
        if filesize is not None:
            body['filesize'] = filesize
        if mime_type is not None:
            body['mimeType'] = mime_type
        if file_hash is not None:
            body['fileHash'] = file_hash
        return await self._post(f'documents/{document_id}/agent-confirm', body)

    # ── Projects ────────────────────────────────────────────────────────

    async def get_projects(self, workspace_id: str) -> dict[str, Any]:
        return await self._get(f'projects/workspace/{workspace_id}')

    async def get_project(self, project_id: str) -> dict[str, Any]:
        return await self._get(f'projects/{project_id}')

    # ── Tasks ───────────────────────────────────────────────────────────

    async def get_tasks(self, project_id: str) -> dict[str, Any]:
        return await self._get(f'projects/{project_id}/tasks')

    async def get_task(self, project_id: str, task_id: str) -> dict[str, Any]:
        return await self._get(f'projects/{project_id}/tasks/{task_id}')

    # ── RAG Retrieval ────────────────────────────────────────────────────

    async def retrieve(
        self,
        collection: str,
        query: str,
        organization_id: str = '_server_injected',
        top_k: int | None = None,
    ) -> dict[str, Any]:
        """Search a RAG collection ('internal' or 'external').

        ``organization_id`` is optional — core-api resolves the correct
        org from the agent task's scoped auth token.  The placeholder
        value ``'_server_injected'`` signals that the MCP server did not
        receive an explicit org from the caller.
        """
        body: dict[str, Any] = {
            'query': query,
            'organization_id': organization_id,
        }
        if top_k is not None:
            body['top_k'] = top_k
        return await self._post(f'retrieve/{collection}', body)


# Singleton
core_api = CoreAPIClient()
