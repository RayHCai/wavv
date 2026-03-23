from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from orchestrator.auth import require_service_secret
from orchestrator.dispatcher import dispatch
from orchestrator.sanitizer import SanitizationError, sanitize_context, sanitize_text
from orchestrator.status_store import get_status_store
from shared.constants import TaskStatus, ToolName
from shared.types import TaskRequest, TaskResult, TaskStatusResponse

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix='/tasks',
    tags=['tasks'],
    dependencies=[Depends(require_service_secret)],
)

# All available tools — every task gets the full set; the agent runtime
# narrows via its own skill config.
_DEFAULT_ALLOWED_TOOLS: list[str] = [
    ToolName.FILE_EXCEL,
    ToolName.FILE_WORD,
    ToolName.FILE_PDF,
    ToolName.BASH,
    ToolName.PYTHON,
    ToolName.MCP_CLIENT,
    ToolName.DOWNLOAD,
    ToolName.SPAWN_SUB_AGENT,
]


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


class SubmitTaskResponse(BaseModel):
    task_id: str
    status: str


@router.post(
    '', response_model=SubmitTaskResponse, status_code=status.HTTP_202_ACCEPTED
)
async def submit_task(body: SubmitTaskRequest) -> SubmitTaskResponse:
    """
    1. Sanitize inputs
    2. Dispatch to agent-runtime queue
    """
    # 1. Sanitize
    try:
        sanitize_text(body.task, field_name='task')
        sanitize_context(body.context.model_dump())
    except SanitizationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # 2. Build + dispatch task — no classification; agent runtime decides execution strategy
    task = TaskRequest(
        agent_task_id=body.agent_task_id,
        auth_token=body.auth_token,
        allowed_tools=_DEFAULT_ALLOWED_TOOLS,
        input_context={**body.context.model_dump(), 'task_description': body.task},
    )

    task_id = dispatch(task)

    # Track initial status
    get_status_store().set_pending(task_id, created_at=task.created_at)

    return SubmitTaskResponse(task_id=task_id, status=TaskStatus.PENDING)


@router.get('/{task_id}', response_model=TaskStatusResponse)
async def get_task_status(task_id: str) -> TaskStatusResponse:
    """Poll for task status and result."""
    record = get_status_store().get(task_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f'Task {task_id!r} not found')
    return record


def record_task_result(result: TaskResult) -> None:
    """Store a completed TaskResult so the polling endpoint can return it."""
    get_status_store().set_result(result)
