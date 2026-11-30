"""Distributed event idempotency via Redis."""

import redis.asyncio as redis
import structlog

from app.core.config import settings
from app.schemas.message import S3ObjectInfo

logger = structlog.get_logger()


class EventIdempotencyManager:
    """Manages distributed event deduplication using Redis.

    All operations fail-open: if Redis is unavailable, events are allowed
    through so processing is never blocked by a cache outage.
    """

    def __init__(self) -> None:
        self._redis_client: redis.Redis | None = None
        self._init_redis_client()

    # ------------------------------------------------------------------
    # Redis initialisation
    # ------------------------------------------------------------------

    def _init_redis_client(self) -> None:
        try:
            if settings.REDIS_URL:
                self._redis_client = redis.Redis.from_url(
                    settings.REDIS_URL,
                    decode_responses=True,
                    socket_connect_timeout=5,
                )
                logger.info(
                    'redis_client_initialized',
                    source='url',
                    db=settings.REDIS_DB,
                )
            elif settings.REDIS_HOST:
                self._redis_client = redis.Redis(
                    host=settings.REDIS_HOST,
                    port=settings.REDIS_PORT,
                    db=settings.REDIS_DB,
                    decode_responses=True,
                    socket_connect_timeout=5,
                )
                logger.info(
                    'redis_client_initialized',
                    source='host',
                    host=settings.REDIS_HOST,
                    port=settings.REDIS_PORT,
                    db=settings.REDIS_DB,
                )
            else:
                logger.warning('redis_not_configured')
        except Exception as e:
            logger.exception('redis_initialization_failed', error=str(e))
            self._redis_client = None

    # ------------------------------------------------------------------
    # Public helpers
    # ------------------------------------------------------------------

    @property
    def redis_client(self) -> redis.Redis | None:
        """Expose the Redis client for shared use (e.g. by JobManager)."""
        return self._redis_client

    @staticmethod
    def generate_key(bucket: str, key: str, s3_object: S3ObjectInfo) -> str:
        """Generate a stable idempotency key from S3 event details.

        Uses ``version_id`` when available (versioned buckets), otherwise
        falls back to ``e_tag``.
        """
        version_id = s3_object.version_id or s3_object.e_tag
        return f's3_event:{bucket}:{key}:{version_id}'

    # ------------------------------------------------------------------
    # Redis operations — all follow the same fail-open pattern
    # ------------------------------------------------------------------

    async def _redis_op(
        self,
        operation_name: str,
        default,
        idempotency_key: str,
        callback,
    ):
        """Execute a Redis operation with fail-open error handling.

        Args:
            operation_name: Name used in warning log on failure.
            default: Value returned when Redis is unavailable or errors.
            idempotency_key: Key for log context.
            callback: Async callable that performs the actual Redis work.

        Returns:
            The result of *callback*, or *default* on failure.
        """
        if not self._redis_client:
            return default

        try:
            return await callback(self._redis_client)
        except Exception as e:
            logger.warning(
                operation_name,
                idempotency_key=idempotency_key,
                error=str(e),
            )
            return default

    async def check_processed(self, idempotency_key: str) -> bool:
        """Return ``True`` if the event was already processed."""
        result = await self._redis_op(
            'redis_check_failed',
            False,
            idempotency_key,
            lambda r: r.get(idempotency_key),
        )
        # _redis_op returns the raw Redis value (bytes | None) on success,
        # or False (the default) on failure / missing client.
        if result is False:
            return False
        return result is not None

    async def mark_processing(self, idempotency_key: str) -> bool:
        """Atomically mark the event as being processed (SET NX).

        Returns ``True`` if successfully marked (no other process owns it),
        ``False`` if another handler already claimed it.  Defaults to
        ``True`` (fail-open) when Redis is unavailable.
        """
        result = await self._redis_op(
            'redis_mark_failed',
            True,
            idempotency_key,
            lambda r: r.set(
                idempotency_key,
                'processing',
                nx=True,
                ex=settings.EVENT_IDEMPOTENCY_TTL,
            ),
        )
        # SET NX returns True/None; _redis_op default is True (fail-open).
        if result is True:
            return True
        return bool(result)

    async def mark_completed(self, idempotency_key: str) -> None:
        """Mark the event as successfully completed."""
        await self._redis_op(
            'redis_completion_mark_failed',
            None,
            idempotency_key,
            lambda r: r.set(
                idempotency_key,
                'completed',
                ex=settings.EVENT_IDEMPOTENCY_TTL,
            ),
        )

    async def clear_processing(self, idempotency_key: str) -> None:
        """Clear the processing marker so the event can be retried."""
        await self._redis_op(
            'redis_clear_failed',
            None,
            idempotency_key,
            lambda r: r.delete(idempotency_key),
        )
