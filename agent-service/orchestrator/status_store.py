from __future__ import annotations

import logging
import os
from abc import ABC, abstractmethod
from datetime import datetime

import redis as redis_lib

from orchestrator.dispatcher import RESULT_KEY_PREFIX, STATUS_KEY_PREFIX, STATUS_TTL
from shared.constants import TaskStatus
from shared.types import TaskResult, TaskStatusResponse

logger = logging.getLogger(__name__)


class TaskStatusStore(ABC):
    @abstractmethod
    def set_pending(self, task_id: str, created_at: datetime) -> None:
        """Record a task as PENDING with its creation timestamp."""

    @abstractmethod
    def get(self, task_id: str) -> TaskStatusResponse | None:
        """Return current status, merging agent-runtime results when available."""

    @abstractmethod
    def set_result(self, result: TaskResult) -> None:
        """Store a completed/failed TaskResult."""


class InMemoryTaskStatusStore(TaskStatusStore):
    def __init__(self) -> None:
        self._store: dict[str, TaskStatusResponse] = {}

    def set_pending(self, task_id: str, created_at: datetime) -> None:
        self._store[task_id] = TaskStatusResponse(
            task_id=task_id,
            status=TaskStatus.PENDING,
            created_at=created_at,
        )

    def get(self, task_id: str) -> TaskStatusResponse | None:
        return self._store.get(task_id)

    def set_result(self, result: TaskResult) -> None:
        existing = self._store.get(result.task_id)
        self._store[result.task_id] = TaskStatusResponse(
            task_id=result.task_id,
            status=result.status,
            result=result,
            created_at=existing.created_at if existing else None,
        )


class RedisTaskStatusStore(TaskStatusStore):
    def __init__(self, client: redis_lib.Redis) -> None:
        self._client = client

    def _status_key(self, task_id: str) -> str:
        return f'{STATUS_KEY_PREFIX}{task_id}'

    def _result_key(self, task_id: str) -> str:
        return f'{RESULT_KEY_PREFIX}{task_id}'

    # -- writes -------------------------------------------------------------

    def set_pending(self, task_id: str, created_at: datetime) -> None:
        resp = TaskStatusResponse(
            task_id=task_id,
            status=TaskStatus.PENDING,
            created_at=created_at,
        )
        self._client.set(
            self._status_key(task_id), resp.model_dump_json(), ex=STATUS_TTL
        )

    def set_result(self, result: TaskResult) -> None:
        created_at = self._read_created_at(result.task_id)
        merged = TaskStatusResponse(
            task_id=result.task_id,
            status=result.status,
            result=result,
            created_at=created_at,
        )
        self._client.set(
            self._status_key(result.task_id),
            merged.model_dump_json(),
            ex=STATUS_TTL,
        )

    # -- reads --------------------------------------------------------------

    def get(self, task_id: str) -> TaskStatusResponse | None:
        raw = self._client.get(self._status_key(task_id))
        if raw is None:
            return None
        record = TaskStatusResponse.model_validate_json(raw)

        if record.status in (TaskStatus.COMPLETED, TaskStatus.FAILED):
            return record

        # Check agent-runtime result key for completion
        result_raw = self._client.get(self._result_key(task_id))
        if result_raw is None:
            return record

        try:
            result = TaskResult.model_validate_json(result_raw)
        except Exception:
            logger.exception('Failed to parse result from Redis for task %s', task_id)
            return record

        merged = TaskStatusResponse(
            task_id=result.task_id,
            status=result.status,
            result=result,
            created_at=record.created_at,
        )
        # Cache terminal state so future polls are a single read
        self._client.set(
            self._status_key(task_id), merged.model_dump_json(), ex=STATUS_TTL
        )
        return merged

    # -- helpers ------------------------------------------------------------

    def _read_created_at(self, task_id: str) -> datetime | None:
        raw = self._client.get(self._status_key(task_id))
        if raw is None:
            return None
        try:
            return TaskStatusResponse.model_validate_json(raw).created_at
        except Exception:
            return None


def _build_store() -> TaskStatusStore:
    url = os.getenv('TASK_QUEUE_URL')
    if url:
        client = redis_lib.from_url(url, decode_responses=True)
        return RedisTaskStatusStore(client)
    return InMemoryTaskStatusStore()


_store: TaskStatusStore = _build_store()


def get_status_store() -> TaskStatusStore:
    return _store
