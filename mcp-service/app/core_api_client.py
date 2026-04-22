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
        """HTTP client authenticated as the current agent (scoped token)."""
        token = agent_auth_token.get()
        return httpx.AsyncClient(
            base_url=self._base_url,
            headers={
                'Authorization': f'Bearer {token}',
                'Content-Type': 'application/json',
            },
            timeout=30.0,
        )

    async def _get(self, path: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(path)
            r.raise_for_status()
            return r.json()

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(path, json=body)
            r.raise_for_status()
            return r.json()

    # ── Documents ───────────────────────────────────────────────────────

    async def get_document(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'/documents/{document_id}')

    async def get_document_download_url(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'/documents/{document_id}/download-url')

    async def get_ocr_download_url(
        self, s3_key: str, expires_in: int = 3600
    ) -> dict[str, Any]:
        return await self._post(
            '/documents/ocr-download-url',
            {'s3Key': s3_key, 'expiresIn': expires_in},
        )

    async def get_document_ocr_download_url(self, document_id: str) -> dict[str, Any]:
        return await self._get(f'/documents/{document_id}/ocr-download-url')

    # ── Projects ────────────────────────────────────────────────────────

    async def get_projects(self, workspace_id: str) -> dict[str, Any]:
        return await self._get(f'/projects/workspace/{workspace_id}')

    async def get_project(self, project_id: str) -> dict[str, Any]:
        return await self._get(f'/projects/{project_id}')

    # ── Tasks ───────────────────────────────────────────────────────────

    async def get_tasks(self, project_id: str) -> dict[str, Any]:
        return await self._get(f'/projects/{project_id}/tasks')

    async def get_task(self, project_id: str, task_id: str) -> dict[str, Any]:
        return await self._get(f'/projects/{project_id}/tasks/{task_id}')

    # ── RAG Retrieval ────────────────────────────────────────────────────

    async def retrieve_internal(
        self,
        query: str,
        organization_id: str,
        top_k: int | None = None,
    ) -> dict[str, Any]:
        return await self._do_retrieve(
            '/retrieve/internal', query, organization_id, top_k
        )

    async def retrieve_external(
        self,
        query: str,
        organization_id: str,
        top_k: int | None = None,
    ) -> dict[str, Any]:
        return await self._do_retrieve(
            '/retrieve/external', query, organization_id, top_k
        )

    async def _do_retrieve(
        self,
        path: str,
        query: str,
        organization_id: str,
        top_k: int | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            'query': query,
            'organization_id': organization_id,
        }
        if top_k is not None:
            body['top_k'] = top_k
        return await self._post(path, body)


# Singleton
core_api = CoreAPIClient()
