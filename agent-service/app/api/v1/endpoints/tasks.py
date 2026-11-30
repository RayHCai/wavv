from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field

from app.core.config import settings
from app.core.constants import TaskStatus, ToolName
from app.schemas.types import TaskRequest
from app.services.agent.sanitizer import (
    SanitizationError,
    sanitize_context,
    sanitize_text,
)
from app.services.agent.tools import mcp_client
from app.services.tasks import run_agent_task

logger = logging.getLogger(__name__)

_bearer_scheme = HTTPBearer()

# ---------------------------------------------------------------------------
# Auth dependency
# ---------------------------------------------------------------------------


async def require_service_secret(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer_scheme)],
) -> None:
    """Reject requests whose Bearer token doesn't match SERVICE_SECRET."""
    if not settings.SERVICE_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail='SERVICE_SECRET is not configured',
        )
    if credentials.credentials != settings.SERVICE_SECRET:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail='Invalid service secret',
        )


# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------


class _CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=lambda s: ''.join(
            word.capitalize() if i else word for i, word in enumerate(s.split('_'))
        ),
        populate_by_name=True,
    )


class TaskContext(_CamelModel):
    document_ids: list[str] = Field(default_factory=list)
    task_ids: list[str] = Field(default_factory=list)
    project_ids: list[str] = Field(default_factory=list)


class SubmitTaskRequest(_CamelModel):
    agent_task_id: str
    auth_token: str
    task: str
    context: TaskContext = Field(default_factory=TaskContext)
    streaming: bool = Field(
        default=True,
        description=(
            'When True, the agent streams progress events '
            '(thinking / content_delta / tool_use) to the core-api SSE endpoint. '
            'When False, only the final response is submitted.'
        ),
    )


class SubmitTaskResponse(BaseModel):
    task_id: str
    status: str


# All available tools — skill config narrows the set per task.
_DEFAULT_ALLOWED_TOOLS: list[str] = [
    ToolName.FILE_EXCEL,
    ToolName.FILE_WORD,
    ToolName.FILE_PDF,
    ToolName.BASH,
    ToolName.PYTHON,
    ToolName.MCP_CLIENT,
    ToolName.DOWNLOAD,
    ToolName.SPAWN_SUB_AGENT,
    ToolName.UPLOAD_DOCUMENT,
    ToolName.WEB_SEARCH,
    ToolName.WEB_FETCH,
    ToolName.SITE_TRAVERSE,
]

# ---------------------------------------------------------------------------
# Routers
# ---------------------------------------------------------------------------

router = APIRouter(
    prefix='/tasks',
    tags=['tasks'],
    dependencies=[Depends(require_service_secret)],
)

# ---------------------------------------------------------------------------
# Shared logic
# ---------------------------------------------------------------------------


def _build_and_enqueue(body: SubmitTaskRequest) -> SubmitTaskResponse:
    """Sanitize inputs, build TaskRequest, enqueue as Celery task."""
    try:
        sanitize_text(body.task, field_name='task')
        sanitize_context(body.context.model_dump())
    except SanitizationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Pre-discover MCP tools so agent-runtime processes skip the round-trip.
    # The in-process TTL cache makes repeated orchestrator calls cheap.
    mcp_tools: list[dict] = []
    if ToolName.MCP_CLIENT in _DEFAULT_ALLOWED_TOOLS and mcp_client.MCP_SERVER_URL:
        try:
            mcp_tools = mcp_client.list_tools(body.auth_token)
        except Exception:
            logger.warning('MCP tool discovery failed at orchestrator', exc_info=True)

    task = TaskRequest(
        agent_task_id=body.agent_task_id,
        auth_token=body.auth_token,
        allowed_tools=_DEFAULT_ALLOWED_TOOLS,
        input_context={**body.context.model_dump(), 'task_description': body.task},
        streaming=body.streaming,
        mcp_tools=mcp_tools,
    )

    run_agent_task.apply_async(
        kwargs={'task_request': task.model_dump(mode='json')},
        task_id=task.task_id,
    )

    logger.info(
        'Task enqueued | task_id=%s agent_task_id=%s', task.task_id, task.agent_task_id
    )
    return SubmitTaskResponse(task_id=task.task_id, status=TaskStatus.PENDING)


# ---------------------------------------------------------------------------
# Authenticated routes
# ---------------------------------------------------------------------------


@router.post(
    '', response_model=SubmitTaskResponse, status_code=status.HTTP_202_ACCEPTED
)
async def submit_task(body: SubmitTaskRequest) -> SubmitTaskResponse:
    """Sanitize inputs and enqueue agent task."""
    return _build_and_enqueue(body)
