from __future__ import annotations

import json
import logging
import os
import shutil
import sys
import tempfile
from pathlib import Path

import redis as redis_lib

from agent_runtime.lifecycle import run_task
from shared.constants import QUEUE_KEY, RESULT_KEY_PREFIX, RESULT_TTL
from shared.types import TaskRequest

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s %(levelname)s %(name)s — %(message)s',
)
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Result writer
# ---------------------------------------------------------------------------


def _post_result(
    result: dict,
    task_id: str,
    redis_client: redis_lib.Redis | None = None,
) -> None:
    """Write TaskResult to Redis (production) or stdout (local dev)."""
    if redis_client is not None:
        key = f'{RESULT_KEY_PREFIX}{task_id}'
        redis_client.set(key, json.dumps(result, default=str), ex=RESULT_TTL)
        logger.info('Result stored in Redis | key=%s', key)
        return
    sys.stdout.write(json.dumps(result, default=str) + '\n')


# ---------------------------------------------------------------------------
# Workspace cleanup
# ---------------------------------------------------------------------------


def _cleanup_workspace(task_id: str) -> None:
    """Remove the task workspace directory created by lifecycle.run_task()."""
    ws = Path(tempfile.gettempdir()) / 'agent_workspace' / task_id
    if ws.exists():
        shutil.rmtree(ws, ignore_errors=True)
        logger.info('Workspace cleaned up | path=%s', ws)


# ---------------------------------------------------------------------------
# Single-task runner (shared by both modes)
# ---------------------------------------------------------------------------


def _run_one(task: TaskRequest, redis_client: redis_lib.Redis | None = None) -> None:
    logger.info('Task received | task_id=%s', task.task_id)
    try:
        result = run_task(task)
        _post_result(result.model_dump(mode='json'), task.task_id, redis_client)
        logger.info('Task done | task_id=%s status=%s', task.task_id, result.status)
    finally:
        _cleanup_workspace(task.task_id)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main() -> None:
    queue_url = os.getenv('TASK_QUEUE_URL')

    if queue_url:
        # Production / Railway: long-running worker — poll Redis indefinitely.
        client = redis_lib.from_url(queue_url, decode_responses=True)
        logger.info('Agent runtime polling Redis queue (key=%s)…', QUEUE_KEY)
        while True:
            try:
                item = client.brpop(QUEUE_KEY, timeout=30)
                if item is None:
                    # Timeout with no tasks — keep polling.
                    logger.debug('Queue empty after 30s, continuing to poll…')
                    continue
                _, payload = item
                task = TaskRequest(**json.loads(payload))
                _run_one(task, client)
            except Exception:
                logger.exception('Unhandled error processing task — continuing to poll')
    else:
        # Local dev: single task from TASK_PAYLOAD env var or stdin, then exit.
        payload_env = os.getenv('TASK_PAYLOAD')
        if payload_env:
            _run_one(TaskRequest(**json.loads(payload_env)))
            return

        logger.info('Reading task payload from stdin…')
        raw = sys.stdin.read().strip()
        if not raw:
            logger.info('No task payload (stdin empty, TASK_PAYLOAD unset). Exiting.')
            return
        _run_one(TaskRequest(**json.loads(raw)))


if __name__ == '__main__':
    main()
