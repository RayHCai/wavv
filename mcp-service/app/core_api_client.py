"""HTTP client for communicating with the WAVV core-api."""

from typing import Any

import httpx

from app.settings import settings


class CoreAPIClient:
    """Wraps core-api HTTP calls with service auth."""

    def __init__(self) -> None:
        self._base_url = settings.CORE_API_BASE_URL.rstrip('/')
        self._headers = {
            'Authorization': f'Bearer {settings.CORE_API_SERVICE_SECRET}',
            'Content-Type': 'application/json',
        }

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._base_url,
            headers=self._headers,
            timeout=30.0,
        )

    # ── Chat ────────────────────────────────────────────────────────────

    async def create_conversation(
        self,
        user_id: str,
        message: str,
        organization_id: str,
    ) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(
                '/chats',
                json={
                    'userId': user_id,
                    'message': message,
                    'organizationId': organization_id,
                },
            )
            r.raise_for_status()
            return r.json()

    async def add_message(self, conversation_id: str, message: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(
                f'/chats/{conversation_id}/messages',
                json={'message': message},
            )
            r.raise_for_status()
            return r.json()

    async def get_conversation_history(self, conversation_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/chats/{conversation_id}/history')
            r.raise_for_status()
            return r.json()

    async def get_conversations(self, user_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get('/chats', params={'userId': user_id})
            r.raise_for_status()
            return r.json()

    async def delete_conversation(self, conversation_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.delete(f'/chats/{conversation_id}')
            r.raise_for_status()
            return r.json()

    # ── Documents ───────────────────────────────────────────────────────

    async def get_document(self, document_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/documents/{document_id}')
            r.raise_for_status()
            return r.json()

    async def get_organization_documents(self, organization_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/documents/organization/{organization_id}')
            r.raise_for_status()
            return r.json()

    async def get_document_download_url(self, document_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(
                '/documents/download-url',
                json={'documentId': document_id},
            )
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

    async def create_project(self, data: dict[str, Any]) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post('/projects', json=data)
            r.raise_for_status()
            return r.json()

    async def update_project(
        self, project_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.patch(f'/projects/{project_id}', json=data)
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

    async def create_task(
        self, project_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post(f'/projects/{project_id}/tasks', json=data)
            r.raise_for_status()
            return r.json()

    async def update_task(
        self, project_id: str, task_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.patch(f'/projects/{project_id}/tasks/{task_id}', json=data)
            r.raise_for_status()
            return r.json()

    async def delete_task(self, project_id: str, task_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.delete(f'/projects/{project_id}/tasks/{task_id}')
            r.raise_for_status()
            return r.json()

    # ── Workspaces ──────────────────────────────────────────────────────

    async def get_workspaces(self, user_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get('/workspaces', params={'userId': user_id})
            r.raise_for_status()
            return r.json()

    async def get_workspace(self, workspace_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/workspaces/{workspace_id}')
            r.raise_for_status()
            return r.json()

    async def create_workspace(self, data: dict[str, Any]) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.post('/workspaces', json=data)
            r.raise_for_status()
            return r.json()

    # ── Organizations ───────────────────────────────────────────────────

    async def get_organization(self, organization_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/organizations/{organization_id}')
            r.raise_for_status()
            return r.json()

    async def get_organization_members(self, organization_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get(f'/organizations/{organization_id}/members')
            r.raise_for_status()
            return r.json()

    # ── Users ───────────────────────────────────────────────────────────

    async def get_user(self, user_id: str) -> dict[str, Any]:
        async with self._client() as c:
            r = await c.get('/users/me', params={'userId': user_id})
            r.raise_for_status()
            return r.json()


# Singleton
core_api = CoreAPIClient()
