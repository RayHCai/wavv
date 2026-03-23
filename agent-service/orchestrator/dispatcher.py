from __future__ import annotations

import json
import logging
import os
from abc import ABC, abstractmethod

import redis as redis_lib

from shared.types import TaskRequest

logger = logging.getLogger(__name__)

QUEUE_KEY = 'wavv:tasks'
RESULT_KEY_PREFIX = 'wavv:result:'
STATUS_KEY_PREFIX = 'wavv:status:'
STATUS_TTL = 86_400  # 24 h, matches agent-runtime RESULT_TTL


class TaskQueue(ABC):
    @abstractmethod
    def enqueue(self, task: TaskRequest) -> None:
        """Put *task* on the queue."""

    @abstractmethod
    def ack(self, task_id: str) -> None:
        """Acknowledge that a task has been consumed (for at-least-once queues)."""


class InMemoryTaskQueue(TaskQueue):
    """Synchronous in-memory queue backed by a plain list."""

    def __init__(self) -> None:
        self._queue: list[dict] = []

    def enqueue(self, task: TaskRequest) -> None:
        payload = task.model_dump(mode='json')
        self._queue.append(payload)
        logger.info('Enqueued task %s', task.task_id)

    def ack(self, task_id: str) -> None:
        self._queue = [t for t in self._queue if t['task_id'] != task_id]


class RedisTaskQueue(TaskQueue):
    """
    Redis-backed queue using a list (LPUSH / BRPOP).
    The agent-runtime does a blocking BRPOP to consume tasks.
    """

    def __init__(self, url: str) -> None:
        self._client = redis_lib.from_url(url, decode_responses=True)

    def enqueue(self, task: TaskRequest) -> None:
        payload = json.dumps(task.model_dump(mode='json'), default=str)
        self._client.lpush(QUEUE_KEY, payload)
        logger.info('Enqueued task %s', task.task_id)

    def ack(self, task_id: str) -> None:
        pass  # BRPOP is destructive; nothing to ack


_queue_url = os.getenv('TASK_QUEUE_URL')
_queue: TaskQueue = RedisTaskQueue(_queue_url) if _queue_url else InMemoryTaskQueue()


def get_queue() -> TaskQueue:
    return _queue


def dispatch(task: TaskRequest) -> str:
    """Enqueue *task* and return its task_id so the caller can poll for results."""

    _queue.enqueue(task)
    return task.task_id
