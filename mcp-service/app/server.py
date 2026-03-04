"""WAVV MCP Server — exposes core-api operations as MCP tools for agents."""

import json

from mcp.server.fastmcp import FastMCP

from app.core_api_client import core_api

mcp = FastMCP(
    'wavv',
    instructions=(
        'WAVV project-management platform tools. Use these to interact with '
        'workspaces, projects, tasks, documents, and chat on behalf of a user.'
    ),
)


# ── Helpers ─────────────────────────────────────────────────────────────


def _fmt(data: dict) -> str:
    """Return pretty-printed JSON for tool responses."""
    return json.dumps(data, indent=2, default=str)


# ── Chat Tools ──────────────────────────────────────────────────────────


@mcp.tool()
async def create_conversation(
    user_id: str,
    message: str,
    organization_id: str,
) -> str:
    """Start a new chat conversation with an initial message."""
    result = await core_api.create_conversation(user_id, message, organization_id)
    return _fmt(result)


@mcp.tool()
async def send_message(conversation_id: str, message: str) -> str:
    """Send a follow-up message in an existing conversation."""
    result = await core_api.add_message(conversation_id, message)
    return _fmt(result)


@mcp.tool()
async def get_conversation_history(conversation_id: str) -> str:
    """Retrieve the full message history for a conversation."""
    result = await core_api.get_conversation_history(conversation_id)
    return _fmt(result)


@mcp.tool()
async def list_conversations(user_id: str) -> str:
    """List all conversations for a user."""
    result = await core_api.get_conversations(user_id)
    return _fmt(result)


@mcp.tool()
async def delete_conversation(conversation_id: str) -> str:
    """Delete a conversation."""
    result = await core_api.delete_conversation(conversation_id)
    return _fmt(result)


# ── Document Tools ──────────────────────────────────────────────────────


@mcp.tool()
async def get_document(document_id: str) -> str:
    """Get metadata for a specific document."""
    result = await core_api.get_document(document_id)
    return _fmt(result)


@mcp.tool()
async def list_organization_documents(organization_id: str) -> str:
    """List all documents belonging to an organization."""
    result = await core_api.get_organization_documents(organization_id)
    return _fmt(result)


@mcp.tool()
async def get_document_download_url(document_id: str) -> str:
    """Get a signed download URL for a document."""
    result = await core_api.get_document_download_url(document_id)
    return _fmt(result)


# ── Workspace Tools ─────────────────────────────────────────────────────


@mcp.tool()
async def list_workspaces(user_id: str) -> str:
    """List all workspaces accessible to a user."""
    result = await core_api.get_workspaces(user_id)
    return _fmt(result)


@mcp.tool()
async def get_workspace(workspace_id: str) -> str:
    """Get details for a specific workspace."""
    result = await core_api.get_workspace(workspace_id)
    return _fmt(result)


@mcp.tool()
async def create_workspace(name: str, organization_id: str) -> str:
    """Create a new workspace in an organization."""
    result = await core_api.create_workspace(
        {
            'name': name,
            'organizationId': organization_id,
        }
    )
    return _fmt(result)


# ── Project Tools ───────────────────────────────────────────────────────


@mcp.tool()
async def list_projects(workspace_id: str) -> str:
    """List all projects in a workspace."""
    result = await core_api.get_projects(workspace_id)
    return _fmt(result)


@mcp.tool()
async def get_project(project_id: str) -> str:
    """Get details for a specific project."""
    result = await core_api.get_project(project_id)
    return _fmt(result)


@mcp.tool()
async def create_project(
    workspace_id: str,
    name: str,
    description: str = '',
) -> str:
    """Create a new project inside a workspace."""
    result = await core_api.create_project(
        {
            'workspaceId': workspace_id,
            'name': name,
            'description': description,
        }
    )
    return _fmt(result)


@mcp.tool()
async def update_project(project_id: str, name: str = '', description: str = '') -> str:
    """Update a project's name or description."""
    data: dict = {}
    if name:
        data['name'] = name
    if description:
        data['description'] = description
    result = await core_api.update_project(project_id, data)
    return _fmt(result)


# ── Task Tools ──────────────────────────────────────────────────────────


@mcp.tool()
async def list_tasks(project_id: str) -> str:
    """List all tasks in a project."""
    result = await core_api.get_tasks(project_id)
    return _fmt(result)


@mcp.tool()
async def get_task(project_id: str, task_id: str) -> str:
    """Get details for a specific task."""
    result = await core_api.get_task(project_id, task_id)
    return _fmt(result)


@mcp.tool()
async def create_task(
    project_id: str,
    title: str,
    description: str = '',
    assignee_id: str = '',
    due_date: str = '',
) -> str:
    """Create a new task in a project."""
    data: dict = {'title': title}
    if description:
        data['description'] = description
    if assignee_id:
        data['assigneeId'] = assignee_id
    if due_date:
        data['dueDate'] = due_date
    result = await core_api.create_task(project_id, data)
    return _fmt(result)


@mcp.tool()
async def update_task(
    project_id: str,
    task_id: str,
    title: str = '',
    description: str = '',
    status: str = '',
    assignee_id: str = '',
) -> str:
    """Update fields on an existing task."""
    data: dict = {}
    if title:
        data['title'] = title
    if description:
        data['description'] = description
    if status:
        data['status'] = status
    if assignee_id:
        data['assigneeId'] = assignee_id
    result = await core_api.update_task(project_id, task_id, data)
    return _fmt(result)


@mcp.tool()
async def delete_task(project_id: str, task_id: str) -> str:
    """Delete a task from a project."""
    result = await core_api.delete_task(project_id, task_id)
    return _fmt(result)


# ── Organization Tools ──────────────────────────────────────────────────


@mcp.tool()
async def get_organization(organization_id: str) -> str:
    """Get details for an organization."""
    result = await core_api.get_organization(organization_id)
    return _fmt(result)


@mcp.tool()
async def list_organization_members(organization_id: str) -> str:
    """List all members of an organization."""
    result = await core_api.get_organization_members(organization_id)
    return _fmt(result)


# ── User Tools ──────────────────────────────────────────────────────────


@mcp.tool()
async def get_user(user_id: str) -> str:
    """Get profile information for a user."""
    result = await core_api.get_user(user_id)
    return _fmt(result)
