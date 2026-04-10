"""HTTP client for communicating with the WAVV core-api."""

from typing import Any

import httpx

from app.auth import agent_auth_token
from app.settings import settings


class CoreAPIClient:
    """Wraps core-api HTTP calls, forwarding the per-request agent token."""

    def __init__(self) -> None:
        self._base_url = settings.CORE_API_BASE_URL.rstrip('/')

    def _client(self) -> httpx.AsyncClient:
        token = agent_auth_token.get()
        return httpx.AsyncClient(
            base_url=self._base_url,
            headers={
                'Authorization': f'Bearer {token}',
                'Content-Type': 'application/json',
            },
            timeout=30.0,
        )

    # ── Documents ───────────────────────────────────────────────────────

    async def get_document(self, document_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/documents/{document_id}')
            r.raise_for_status()
            return r.json()

    async def get_document_download_url(self, document_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/documents/{document_id}/download-url')
            r.raise_for_status()
            return r.json()

    async def get_ocr_download_url(
        self, s3_key: str, expires_in: int = 3600
    ) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(
                '/documents/ocr-download-url',
                json={'s3Key': s3_key, 'expiresIn': expires_in},
            )
            r.raise_for_status()
            return r.json()

    async def get_document_ocr_download_url(self, document_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/documents/{document_id}/ocr-download-url')
            r.raise_for_status()
            return r.json()

    # ── Projects ────────────────────────────────────────────────────────

    async def get_projects(self, workspace_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/projects/workspace/{workspace_id}')
            r.raise_for_status()
            return r.json()

    async def get_project(self, project_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/projects/{project_id}')
            r.raise_for_status()
            return r.json()

    # ── Tasks ───────────────────────────────────────────────────────────

    async def get_tasks(self, project_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/projects/{project_id}/tasks')
            r.raise_for_status()
            return r.json()

    async def get_task(self, project_id: str, task_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/projects/{project_id}/tasks/{task_id}')
            r.raise_for_status()
            return r.json()

    # ── Chunks ───────────────────────────────────────────────────────────

    async def get_chunk(self, chunk_id: str, organization_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(
                f'/chunks/{chunk_id}',
                params={'organization_id': organization_id},
            )
            return r.json()


# Singleton
core_api = CoreAPIClient()
