from __future__ import annotations

import logging

from billiard.exceptions import SoftTimeLimitExceeded

from app.schemas.types import TaskRequest, TaskResult
from app.services.agent.core_api_client import get_core_api_client
from app.services.agent.lifecycle import run_task
from app.services.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(
    bind=True,
    name='tasks.run_agent',
    max_retries=0,  # Agent lifecycle has its own internal retry loop (max 2x)
)
def run_agent_task(self, task_request: dict) -> dict:
    """Execute a full agent lifecycle as a Celery task.

    Receives the serialized TaskRequest dict, deserializes it, runs the
    plan → execute → evaluate lifecycle, and returns the TaskResult dict.

    All intermediate progress events and the final response are pushed to
    core-api directly from within the lifecycle — Celery is only responsible
    for task dispatch and result storage.
    """
    task = TaskRequest(**task_request)
    logger.info(
        'Agent task starting | celery_id=%s agent_task_id=%s',
        self.request.id,
        task.agent_task_id,
    )

    try:
        result: TaskResult = run_task(task)
        logger.info(
            'Agent task complete | celery_id=%s agent_task_id=%s status=%s',
            self.request.id,
            task.agent_task_id,
            result.status,
        )
        return result.model_dump(mode='json')

    except SoftTimeLimitExceeded:
        logger.exception(
            'Agent task timed out | celery_id=%s agent_task_id=%s',
            self.request.id,
            task.agent_task_id,
        )
        # Best-effort: push an error event to core-api so the SSE stream closes cleanly
        try:
            get_core_api_client().push_stream_event(
                agent_task_id=task.agent_task_id,
                auth_token=task.auth_token,
                event='error',
                data={'message': 'Agent task exceeded maximum run time (30 minutes)'},
            )
        except Exception:
            logger.debug('Failed to push timeout error event', exc_info=True)
        raise
