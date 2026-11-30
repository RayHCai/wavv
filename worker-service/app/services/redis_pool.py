"""Shared Redis connection pools for sync and async usage.

Avoids creating a new connection on every call to ``redis.from_url`` /
``aioredis.from_url``.  Both pools are lazy-initialized on first use.
"""

import redis
import redis.asyncio as aioredis

from app.core.config import settings

_sync_pool: redis.ConnectionPool | None = None
_async_pool: aioredis.ConnectionPool | None = None
_async_text_pool: aioredis.ConnectionPool | None = None


def get_sync_redis() -> redis.Redis:
    """Return a sync Redis client backed by a shared connection pool."""
    global _sync_pool  # noqa: PLW0603
    if _sync_pool is None:
        _sync_pool = redis.ConnectionPool.from_url(settings.CELERY_BROKER_URL)
    return redis.Redis(connection_pool=_sync_pool)


def get_async_redis() -> aioredis.Redis:
    """Return an async Redis client (bytes mode) backed by a shared pool."""
    global _async_pool  # noqa: PLW0603
    if _async_pool is None:
        _async_pool = aioredis.ConnectionPool.from_url(
            settings.CELERY_BROKER_URL, decode_responses=False
        )
    return aioredis.Redis(connection_pool=_async_pool)


def get_async_redis_text() -> aioredis.Redis:
    """Return an async Redis client (decode_responses=True) backed by a shared pool."""
    global _async_text_pool  # noqa: PLW0603
    if _async_text_pool is None:
        _async_text_pool = aioredis.ConnectionPool.from_url(
            settings.CELERY_BROKER_URL, decode_responses=True
        )
    return aioredis.Redis(connection_pool=_async_text_pool)
