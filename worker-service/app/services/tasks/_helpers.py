"""Shared helpers for Celery tasks: event loop, job status, locking, idempotency."""

import asyncio
import threading
from typing import Any
from urllib.parse import quote

import structlog

from app.core.config import settings
from app.services.core_api_client import get_core_api_client
from app.services.redis_pool import get_sync_redis

logger = structlog.get_logger()


# ---------------------------------------------------------------------------
# Persistent event loop for running async code inside sync Celery tasks
# ---------------------------------------------------------------------------

_worker_loop: asyncio.AbstractEventLoop | None = None
_loop_lock = threading.Lock()


def _get_worker_loop() -> asyncio.AbstractEventLoop:
    """Get or create a persistent event loop for this Celery worker process.

    Reusing the same loop avoids the 'Event loop is closed' error caused by
    singleton httpx clients whose transports are bound to a previous
    (now-closed) loop created by asyncio.run().
    """
    global _worker_loop  # noqa: PLW0603
    with _loop_lock:
        if _worker_loop is None or _worker_loop.is_closed():
            _worker_loop = asyncio.new_event_loop()
        return _worker_loop


def run_async(coro):
    """Run an async coroutine on the worker's persistent event loop."""
    loop = _get_worker_loop()
    return loop.run_until_complete(coro)


# ---------------------------------------------------------------------------
# Document status management (Core API calls)
# ---------------------------------------------------------------------------


async def _mark_document_failed(
    document_id: str,
    failure_status: str,
    failure_reason: str,
    failure_message: str,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """Mark a document as failed in the Core API with detailed error information."""
    try:
        core_api_client = get_core_api_client()
        await core_api_client.post(
            endpoint=f'/api/v1/documents/{document_id}/mark-failed',
            data={
                'failureStatus': failure_status,
                'failureReason': failure_reason,
                'failureMessage': failure_message,
                'failureDetails': failure_details or {},
            },
        )
        logger.info(
            'document_marked_as_failed',
            document_id=document_id,
            failure_status=failure_status,
            failure_reason=failure_reason,
        )
    except Exception as e:
        logger.exception(
            'failed_to_mark_document_as_failed',
            document_id=document_id,
            failure_status=failure_status,
            error=str(e),
        )


async def _can_retry_document(document_id: str) -> bool:
    """Check if a document can be retried based on its status and retry count."""
    try:
        core_api_client = get_core_api_client()
        response = await core_api_client.get(
            endpoint=f'/api/v1/documents/{document_id}/can-retry'
        )
        return response.get('data', {}).get('canRetry', False)
    except Exception as e:
        logger.exception(
            'failed_to_check_document_retry_status',
            document_id=document_id,
            error=str(e),
        )
        return True


async def _increment_document_retry_count(document_id: str) -> None:
    """Increment the retry count for a document."""
    try:
        core_api_client = get_core_api_client()
        await core_api_client.post(
            endpoint=f'/api/v1/documents/{document_id}/increment-retry',
            data={},
        )
        logger.info('document_retry_count_incremented', document_id=document_id)
    except Exception as e:
        logger.exception(
            'failed_to_increment_document_retry_count',
            document_id=document_id,
            error=str(e),
        )


async def _check_and_increment_retry(document_id: str) -> bool:
    """Check retry eligibility and increment count if eligible."""
    can_retry = await _can_retry_document(document_id)
    if can_retry:
        await _increment_document_retry_count(document_id)
    return can_retry


# ---------------------------------------------------------------------------
# Job status management (Core API calls)
# ---------------------------------------------------------------------------


async def _update_job_status(
    job_id: str,
    status: str,
    max_retries: int = 5,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """Update job status in Core API with retry logic.

    Raises:
        Exception: If all retry attempts fail
    """
    last_exception = None
    data: dict[str, Any] = {'status': status}
    if status == 'FAILED' and (failure_reason or failure_message or failure_details):
        if failure_reason:
            data['failureReason'] = failure_reason
        if failure_message:
            data['failureMessage'] = failure_message
        if failure_details:
            data['failureDetails'] = failure_details

    for attempt in range(max_retries):
        try:
            core_api_client = get_core_api_client()
            await core_api_client.patch(
                endpoint=f'/api/v1/jobs/{job_id}/status',
                data=data,
            )
        except Exception as e:
            last_exception = e
            logger.warning(
                'job_status_update_failed_retrying',
                job_id=job_id,
                status=status,
                attempt=attempt + 1,
                max_retries=max_retries,
                error=str(e),
            )

            if attempt < max_retries - 1:
                await asyncio.sleep(2**attempt)
        else:
            logger.info(
                'job_status_updated', job_id=job_id, status=status, attempt=attempt + 1
            )
            return

    logger.critical(
        'job_status_update_failed_all_retries',
        job_id=job_id,
        status=status,
        max_retries=max_retries,
        error=str(last_exception),
    )
    raise last_exception


def _update_child_job_status_sync(
    child_job_id: str | None,
    status: str,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """Update child job status synchronously (wrapper for async function)."""
    if child_job_id:
        run_async(
            _update_job_status(
                child_job_id,
                status,
                failure_reason=failure_reason,
                failure_message=failure_message,
                failure_details=failure_details,
            )
        )


def _heartbeat_job(job_id: str | None) -> None:
    """Send a heartbeat for a job. Non-critical: failures are logged only."""
    if not job_id:
        return

    try:
        core_api_client = get_core_api_client()
        run_async(
            core_api_client.patch(
                endpoint=f'/api/v1/jobs/{job_id}/heartbeat',
                data={},
            )
        )
    except Exception as e:
        logger.warning('job_heartbeat_failed', job_id=job_id, error=str(e))


def _safe_update_job_status(
    child_job_id: str | None,
    status: str,
    context: str,
    log_level: str = 'exception',
    raise_on_error: bool = False,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
    **extra_context,
) -> None:
    """Safely update job status with error handling and logging."""
    if not child_job_id:
        return

    try:
        run_async(
            _update_job_status(
                child_job_id,
                status,
                failure_reason=failure_reason,
                failure_message=failure_message,
                failure_details=failure_details,
            )
        )
    except Exception as e:
        log_func = getattr(logger, log_level)
        log_func(
            f'failed_to_update_job_{context}',
            child_job_id=child_job_id,
            status=status,
            error=str(e),
            **extra_context,
        )
        if raise_on_error:
            raise


def _fail_both_jobs(
    child_job_id: str | None,
    parent_job_id: str | None,
    *,
    context: str,
    failure_reason: str,
    failure_message: str,
    failure_details: dict[str, Any] | None = None,
    original_error: str | None = None,
) -> None:
    """Update both child and parent job status to FAILED."""
    extra = {'original_error': original_error} if original_error else {}
    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context=context,
        log_level='critical',
        raise_on_error=True,
        failure_reason=failure_reason,
        failure_message=failure_message,
        failure_details=failure_details,
        **extra,
    )
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context=context,
        log_level='critical',
        raise_on_error=False,
        failure_reason=failure_reason,
        failure_message=failure_message,
        failure_details=failure_details,
    )


def _check_retry_or_permanent_fail(
    document_id: str | None,
    document_key: str,
    error: str,
    log_event: str,
) -> dict[str, Any] | None:
    """Check retry eligibility and return a failure dict if max retries exceeded."""
    can_retry = True
    if document_id:
        can_retry = run_async(_check_and_increment_retry(document_id))
    if not can_retry:
        logger.exception(log_event, document_key=document_key, error=error)
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Max retries exceeded',
            'permanent_failure': True,
        }
    return None


# ---------------------------------------------------------------------------
# Chord callback helpers (shared by processing + embedding callbacks)
# ---------------------------------------------------------------------------


def _handle_callback_failure(
    *,
    document_id: str | None,
    document_key: str,
    child_job_id: str | None,
    parent_job_id: str | None,
    failure_status: str,
    failure_reason: str,
    failure_message: str,
    failure_details: dict[str, Any],
    context: str,
) -> dict[str, Any]:
    """Common failure handling for chord callbacks and error handlers.

    Marks the document as failed, updates both jobs to FAILED, and releases
    the processing lock. Returns a standard failure response dict.
    """
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status=failure_status,
                failure_reason=failure_reason,
                failure_message=failure_message,
                failure_details=failure_details,
            )
        )

    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context=context,
        log_level='critical',
        raise_on_error=False,
        failure_reason=failure_reason,
        failure_message=failure_message,
        failure_details=failure_details,
        document_key=document_key,
    )
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context=context,
        log_level='critical',
        raise_on_error=False,
        document_key=document_key,
    )
    _force_release_processing_lock(child_job_id)

    return {
        'success': False,
        'document_key': document_key,
        'document_id': document_id,
        'message': failure_message,
    }


def _handle_callback_success(
    *,
    child_job_id: str | None,
    parent_job_id: str | None,
    context: str,
    document_key: str,
    **extra_log_context,
) -> None:
    """Common success handling for chord callbacks: mark both jobs COMPLETED and release lock."""
    _safe_update_job_status(
        child_job_id,
        'COMPLETED',
        context=context,
        log_level='critical',
        raise_on_error=True,
        document_key=document_key,
        **extra_log_context,
    )
    _safe_update_job_status(
        parent_job_id,
        'COMPLETED',
        context=context,
        log_level='critical',
        raise_on_error=False,
        document_key=document_key,
    )
    _force_release_processing_lock(child_job_id)


# ---------------------------------------------------------------------------
# Idempotency token management (Core API backed)
# ---------------------------------------------------------------------------


async def _check_idempotency_token(token: str) -> dict[str, Any] | None:
    """Check if an idempotency token exists and retrieve its result."""
    try:
        core_api_client = get_core_api_client()
        encoded_token = quote(token, safe='')
        response = await core_api_client.get(
            endpoint=f'/api/v1/internal/idempotency/{encoded_token}'
        )

        if response.get('success') and response.get('data'):
            return response['data'].get('result')

    except Exception as e:
        logger.warning('idempotency_check_failed', token=token, error=str(e))

    return None


async def _store_idempotency_token(
    token: str,
    result: dict[str, Any],
    operation_type: str = 'process_document',
    resource_id: str = '',
) -> None:
    """Store an idempotency token with its result."""
    try:
        core_api_client = get_core_api_client()
        await core_api_client.post(
            endpoint='/api/v1/internal/idempotency',
            data={
                'token': token,
                'operationType': operation_type,
                'resourceId': resource_id,
                'result': result,
                'ttlSeconds': settings.IDEMPOTENCY_TOKEN_TTL,
            },
        )
        logger.info('idempotency_token_stored', token=token)

    except Exception as e:
        logger.exception('idempotency_token_store_failed', token=token, error=str(e))


# ---------------------------------------------------------------------------
# Distributed locking (Redis SETNX)
# ---------------------------------------------------------------------------


def _acquire_processing_lock(
    child_job_id: str | None,
    task_id: str,
    lock_ttl: int | None = None,
) -> bool:
    """Acquire a distributed lock to prevent duplicate processing of the same job.

    Uses Redis SETNX to ensure only one Celery task processes a given child job.
    """
    if not child_job_id:
        return True

    lock_ttl = lock_ttl or settings.PROCESSING_LOCK_TTL
    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = get_sync_redis()
        acquired = r.set(lock_key, task_id, nx=True, ex=lock_ttl)
        if acquired:
            return True

        existing = r.get(lock_key)
        if existing and existing.decode() == task_id:
            r.expire(lock_key, lock_ttl)
            return True

        logger.info(
            'duplicate_task_skipped',
            child_job_id=child_job_id,
            task_id=task_id,
            held_by_task_id=existing.decode() if existing else 'unknown',
            lock_key=lock_key,
        )

    except Exception as e:
        logger.warning('processing_lock_error', child_job_id=child_job_id, error=str(e))
        return True
    else:
        return False


def _release_processing_lock(child_job_id: str | None, task_id: str) -> None:
    """Release a processing lock only if the current task holds it."""
    if not child_job_id:
        return

    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = get_sync_redis()
        existing = r.get(lock_key)
        if existing and existing.decode() == task_id:
            r.delete(lock_key)
    except Exception as e:
        logger.warning(
            'processing_lock_release_error', child_job_id=child_job_id, error=str(e)
        )


def _force_release_processing_lock(child_job_id: str | None) -> None:
    """Unconditionally release a processing lock.

    Used by chord callbacks that run under a different task_id than the
    orchestrator that acquired the lock.
    """
    if not child_job_id:
        return

    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = get_sync_redis()
        r.delete(lock_key)
    except Exception as e:
        logger.warning(
            'processing_lock_force_release_error',
            child_job_id=child_job_id,
            error=str(e),
        )
