import asyncio
from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import redis
import structlog
from celery import chord, group

from app.core.config import settings
from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_processor import (
    calculate_batch_ranges,
    complete_and_upload_document,
    get_pdf_page_count,
    merge_docling_outputs,
    process_single_pdf_batch,
    process_with_docling,
    repair_pdf,
    split_pdf_all_batches,
    validate_result,
)
from app.services.business_logic.document_utils import (
    cleanup_temp_file,
    download_document,
    load_docling_json,
)
from app.services.celery_app import celery_app
from app.services.core_api_client import CoreAPIClient
from app.services.langfuse_client import (
    chat_trace,
    document_embedding_trace,
    document_processing_trace,
)
from app.services.langfuse_client import (
    flush as langfuse_flush,
)

logger = structlog.get_logger()


def run_async(coro):
    """Run an async coroutine in a fresh event loop with proper transport cleanup."""

    async def _with_cleanup():
        try:
            return await coro
        finally:
            # Yield control so httpx transport close() callbacks complete
            # before the event loop is destroyed by asyncio.run()
            await asyncio.sleep(0)

    return asyncio.run(_with_cleanup())


async def _mark_document_failed(
    document_id: str,
    failure_status: str,
    failure_reason: str,
    failure_message: str,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """
    Mark a document as failed in the Core API with detailed error information.

    Args:
        document_id: Document ID to mark as failed
        failure_status: Specific failure status (FAILED_CORRUPTED, FAILED_UNSUPPORTED, etc.)
        failure_reason: Short error code
        failure_message: Human-readable error description
        failure_details: Optional detailed error information
    """
    try:
        core_api_client = CoreAPIClient()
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
    """
    Check if a document can be retried based on its status and retry count.

    Args:
        document_id: Document ID to check

    Returns:
        True if document can be retried, False otherwise
    """
    try:
        core_api_client = CoreAPIClient()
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
        # Default to allowing retry if check fails
        return True


async def _increment_document_retry_count(document_id: str) -> None:
    """
    Increment the retry count for a document.

    Args:
        document_id: Document ID to increment retry count for
    """
    try:
        core_api_client = CoreAPIClient()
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


async def _update_job_status(
    job_id: str,
    status: str,
    max_retries: int = 5,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """
    Update job status in Core API with retry logic.

    Args:
        job_id: ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
        max_retries: Maximum number of retry attempts
        failure_reason: Categorized failure reason (when status is FAILED)
        failure_message: Human-readable failure message (when status is FAILED)
        failure_details: Additional failure context (when status is FAILED)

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
            core_api_client = CoreAPIClient()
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

            # Exponential backoff before retry (skip on last attempt)
            if attempt < max_retries - 1:
                await asyncio.sleep(2**attempt)
        else:
            logger.info(
                'job_status_updated', job_id=job_id, status=status, attempt=attempt + 1
            )
            return  # Success - exit function

    # All retries failed - log critical error and raise
    logger.critical(
        'job_status_update_failed_all_retries',
        job_id=job_id,
        status=status,
        max_retries=max_retries,
        error=str(last_exception),
    )
    raise last_exception


async def _check_idempotency_token(token: str) -> dict[str, Any] | None:
    """
    Check if an idempotency token exists and retrieve its result.

    Args:
        token: Idempotency token to check

    Returns:
        Cached result if token exists, None otherwise
    """
    try:
        core_api_client = CoreAPIClient()
        # URL-encode the token to handle special characters like forward slashes
        # This prevents the token from being interpreted as multiple path segments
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
    """
    Store an idempotency token with its result.

    Args:
        token: Idempotency token
        result: Operation result to cache
        operation_type: Type of operation
        resource_id: Resource identifier (document_id, etc.)
    """
    try:
        core_api_client = CoreAPIClient()
        await core_api_client.post(
            endpoint='/api/v1/internal/idempotency',
            data={
                'token': token,
                'operationType': operation_type,
                'resourceId': resource_id,
                'result': result,
                'ttlSeconds': 86400,  # 24 hours
            },
        )
        logger.info('idempotency_token_stored', token=token)

    except Exception as e:
        logger.exception('idempotency_token_store_failed', token=token, error=str(e))
        # Don't fail the task if token storage fails


def _acquire_processing_lock(
    child_job_id: str | None,
    task_id: str,
    lock_ttl: int = 7200,
) -> bool:
    """Acquire a distributed lock to prevent duplicate processing of the same job.

    Uses Redis SETNX to ensure only one Celery task processes a given child job.
    Handles Celery retries (same task_id) by checking if we already hold the lock.

    Args:
        child_job_id: Child job ID to lock on. If None, lock is skipped.
        task_id: Celery task ID (used as lock value for ownership checks).
        lock_ttl: Lock expiry in seconds (safety net for crashes). Default 2 hours.

    Returns:
        True if the lock was acquired (or already held by this task), False if
        another task holds it (duplicate).
    """
    if not child_job_id:
        return True

    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = redis.from_url(settings.CELERY_BROKER_URL)
        acquired = r.set(lock_key, task_id, nx=True, ex=lock_ttl)
        if acquired:
            return True

        # Check if we already hold the lock (Celery retry reuses the same task_id)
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
        return True  # Don't block processing on lock failures
    else:
        return False


def _release_processing_lock(child_job_id: str | None, task_id: str) -> None:
    """Release a processing lock so that Celery retries can re-acquire it.

    Only releases the lock if the current task holds it (prevents releasing
    another task's lock).

    Args:
        child_job_id: Child job ID to release lock for.
        task_id: Celery task ID (only releases if this matches the lock value).
    """
    if not child_job_id:
        return

    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = redis.from_url(settings.CELERY_BROKER_URL)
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
    orchestrator that acquired the lock.  By the time a chord callback fires
    the lock has served its purpose, so ownership checks are unnecessary.

    Args:
        child_job_id: Child job ID to release lock for.
    """
    if not child_job_id:
        return

    lock_key = f'processing_lock:{child_job_id}'
    try:
        r = redis.from_url(settings.CELERY_BROKER_URL)
        r.delete(lock_key)
    except Exception as e:
        logger.warning(
            'processing_lock_force_release_error',
            child_job_id=child_job_id,
            error=str(e),
        )


def _update_child_job_status_sync(
    child_job_id: str | None,
    status: str,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """
    Update child job status synchronously (wrapper for async function).

    Args:
        child_job_id: Optional child ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
        failure_reason: Categorized failure reason (when status is FAILED)
        failure_message: Human-readable failure message (when status is FAILED)
        failure_details: Additional failure context (when status is FAILED)

    Raises:
        Exception: If status update fails after all retries
    """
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
    """
    Send a heartbeat for a job, touching its updatedAt to signal progress.
    Non-critical: failures are logged but do not propagate.

    Args:
        job_id: Optional ServiceJob ID to heartbeat
    """
    if not job_id:
        return

    try:
        core_api_client = CoreAPIClient()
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
    """
    Safely update job status with error handling and logging.

    Args:
        child_job_id: Optional child ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
        context: Description of when this update is happening (for logging)
        log_level: Log level to use ('exception', 'critical', 'error')
        raise_on_error: Whether to raise exception on status update failure
        failure_reason: Categorized failure reason (when status is FAILED)
        failure_message: Human-readable failure message (when status is FAILED)
        failure_details: Additional failure context (when status is FAILED)
        **extra_context: Additional context to include in logs

    Raises:
        Exception: If raise_on_error=True and status update fails
    """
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


# ---------------------------------------------------------------------------
# S3 Signed URL Helpers (for cross-instance file transfer via Core API)
# ---------------------------------------------------------------------------


async def _get_signed_download_url(document_key: str) -> str:
    """Request a fresh signed download URL from Core API.

    Args:
        document_key: S3 key for the document or batch file

    Returns:
        Pre-signed download URL

    Raises:
        CoreAPIError: If Core API request fails
    """
    core_api_client = CoreAPIClient()
    response = await core_api_client.post(
        endpoint='/api/v1/internal/signed-url/download',
        data={'key': document_key},
    )
    if not response.get('success'):
        raise CoreAPIError(
            message=f'Failed to get signed download URL for {document_key}',
            response=response,
        )
    url = response.get('data', {}).get('downloadUrl')
    if not url:
        raise CoreAPIError(
            message=f'No downloadUrl in response for {document_key}',
            response=response,
        )
    return url


async def _get_signed_upload_url(
    key: str, content_type: str = 'application/pdf'
) -> str:
    """Request a signed upload URL from Core API.

    Args:
        key: Target S3 key
        content_type: MIME type of the upload

    Returns:
        Pre-signed upload URL

    Raises:
        CoreAPIError: If Core API request fails
    """
    core_api_client = CoreAPIClient()
    response = await core_api_client.post(
        endpoint='/api/v1/internal/signed-url/upload',
        data={'key': key, 'contentType': content_type},
    )
    if not response.get('success'):
        raise CoreAPIError(
            message=f'Failed to get signed upload URL for {key}',
            response=response,
        )
    url = response.get('data', {}).get('uploadUrl')
    if not url:
        raise CoreAPIError(
            message=f'No uploadUrl in response for {key}',
            response=response,
        )
    return url


async def _delete_s3_batch_keys(keys: list[str]) -> None:
    """Delete temporary batch files from S3 via Core API.

    Non-critical: failures are logged but do not propagate.

    Args:
        keys: List of S3 keys to delete
    """
    if not keys:
        return
    try:
        core_api_client = CoreAPIClient()
        await core_api_client.post(
            endpoint='/api/v1/internal/signed-url/delete-batch',
            data={'keys': keys},
        )
        logger.info('batch_s3_keys_deleted', count=len(keys))
    except Exception as e:
        logger.warning('batch_s3_keys_delete_failed', keys=keys, error=str(e))


async def _upload_file_to_s3(file_path: str, upload_url: str) -> None:
    """Upload a local file to S3 using a pre-signed upload URL.

    Args:
        file_path: Path to the local file
        upload_url: Pre-signed S3 upload URL
    """
    with Path(file_path).open('rb') as f:
        content = f.read()

    async with httpx.AsyncClient() as client:
        response = await client.put(
            upload_url,
            content=content,
            headers={'Content-Type': 'application/pdf'},
            timeout=300.0,
        )
        response.raise_for_status()


async def _download_via_signed_url(
    document_key: str, filename: str | None = None
) -> str:
    """Get a signed download URL and download the document in one async context.

    Args:
        document_key: S3 key for the document or batch file
        filename: Optional filename hint for the temp file (defaults to document_key)

    Returns:
        Path to the downloaded temporary file
    """
    download_url = await _get_signed_download_url(document_key)
    return await download_document(download_url, filename or document_key)


async def _check_and_increment_retry(document_id: str) -> bool:
    """Check retry eligibility and increment count if eligible.

    Args:
        document_id: Document ID to check

    Returns:
        True if the document can be retried, False if max retries exceeded
    """
    can_retry = await _can_retry_document(document_id)
    if can_retry:
        await _increment_document_retry_count(document_id)
    return can_retry


async def _upload_batches_to_s3(batch_paths: list[str], batch_prefix: str) -> list[str]:
    """Upload multiple batch files to S3 via signed upload URLs.

    Args:
        batch_paths: Local paths to batch PDF files
        batch_prefix: S3 key prefix for batch files

    Returns:
        List of S3 keys for the uploaded batches
    """
    batch_s3_keys = []
    for idx, local_path in enumerate(batch_paths):
        batch_s3_key = f'{batch_prefix}/batch_{idx}.pdf'
        batch_s3_keys.append(batch_s3_key)

        upload_url = await _get_signed_upload_url(batch_s3_key)
        await _upload_file_to_s3(local_path, upload_url)

        logger.info(
            'batch_uploaded_to_s3',
            batch_index=idx,
            s3_key=batch_s3_key,
        )
    return batch_s3_keys


def _handle_http_error(
    e: httpx.HTTPStatusError,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
) -> dict[str, Any] | None:
    """
    Handle HTTP errors during document processing.

    Args:
        e: HTTP status error
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID

    Returns:
        Error response dict if permanent failure (don't retry), None if should retry
    """
    if e.response.status_code == HTTPStatus.NOT_FOUND:
        _update_child_job_status_sync(
            child_job_id,
            'FAILED',
            failure_reason='DOCUMENT_NOT_FOUND',
            failure_message='Document not found or URL expired (404)',
            failure_details={'status_code': 404, 'document_key': document_key},
        )
    elif e.response.status_code == HTTPStatus.FORBIDDEN:
        _update_child_job_status_sync(
            child_job_id,
            'FAILED',
            failure_reason='ACCESS_DENIED',
            failure_message='Access denied to document (403) — check S3/IAM permissions',
            failure_details={
                'status_code': 403,
                'error': str(e),
                'document_key': document_key,
            },
        )
    else:
        _update_child_job_status_sync(
            child_job_id,
            'FAILED',
            failure_reason='HTTP_ERROR',
            failure_message=f'HTTP error {e.response.status_code} during document download',
            failure_details={
                'status_code': e.response.status_code,
                'error': str(e),
                'document_key': document_key,
            },
        )

    # Handle 404 as permanent failure
    if e.response.status_code == HTTPStatus.NOT_FOUND:
        logger.exception(
            'document_not_found_permanent_failure',
            document_key=document_key,
            status_code=e.response.status_code,
            task_id=task_request_id,
            error=str(e),
        )

        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_UNSUPPORTED',
                    failure_reason='DOCUMENT_NOT_FOUND',
                    failure_message='Document not found or URL expired (404)',
                    failure_details={
                        'status_code': e.response.status_code,
                        'error': str(e),
                        'document_key': document_key,
                    },
                )
            )

        return {
            'success': False,
            'document_key': document_key,
            'error': 'Document not found or URL expired (404)',
            'permanent_failure': True,
        }

    # Handle 403 as permanent failure — retrying won't fix an IAM/permissions issue
    if e.response.status_code == HTTPStatus.FORBIDDEN:
        logger.exception(
            'document_access_denied_permanent_failure',
            document_key=document_key,
            status_code=e.response.status_code,
            task_id=task_request_id,
            error=str(e),
        )

        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_UNSUPPORTED',
                    failure_reason='ACCESS_DENIED',
                    failure_message='Access denied to document (403) — check S3/IAM permissions',
                    failure_details={
                        'status_code': e.response.status_code,
                        'error': str(e),
                        'document_key': document_key,
                    },
                )
            )

        return {
            'success': False,
            'document_key': document_key,
            'error': 'Access denied to document (403) — check S3/IAM permissions',
            'permanent_failure': True,
        }

    # Mark as processing failure for other HTTP errors
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='HTTP_ERROR',
                failure_message=f'HTTP error {e.response.status_code} during document download',
                failure_details={
                    'status_code': e.response.status_code,
                    'error': str(e),
                    'document_key': document_key,
                },
            )
        )

    # Check retry eligibility
    can_retry = True
    if document_id:
        can_retry = run_async(_check_and_increment_retry(document_id))

    if not can_retry:
        logger.exception(
            'document_processing_max_retries_exceeded',
            document_key=document_key,
            error=str(e),
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Max retries exceeded',
            'permanent_failure': True,
        }

    logger.warning(
        'document_download_http_error_retrying',
        document_key=document_key,
        status_code=e.response.status_code,
        error=str(e),
        response_body=e.response.text,
        task_id=task_request_id,
    )
    return None  # Signal to retry


def _handle_runtime_error(
    e: RuntimeError,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
) -> dict[str, Any] | None:
    """
    Handle runtime errors during document processing.

    Args:
        e: Runtime error
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID

    Returns:
        Error response dict if permanent failure (don't retry), None if should retry
    """
    error_str = str(e).lower()

    # Categorize the failure reason
    if 'pdf' in error_str and (
        'corrupt' in error_str
        or 'invalid' in error_str
        or 'validation failed' in error_str
    ):
        failure_reason = 'PDF_CORRUPTED'
        failure_message = 'PDF file is corrupted and could not be repaired'
    elif 'unsupported' in error_str or 'not supported' in error_str:
        failure_reason = 'UNSUPPORTED_FORMAT'
        failure_message = 'File format is not supported'
    elif 'too large' in error_str or 'size' in error_str or 'timeout' in error_str:
        failure_reason = 'FILE_TOO_LARGE'
        failure_message = 'File is too large to process'
    else:
        failure_reason = 'PROCESSING_ERROR'
        failure_message = 'Document processing failed'

    _update_child_job_status_sync(
        child_job_id,
        'FAILED',
        failure_reason=failure_reason,
        failure_message=failure_message,
        failure_details={'error': str(e), 'document_key': document_key},
    )

    # PDF corruption
    if 'pdf' in error_str and (
        'corrupt' in error_str
        or 'invalid' in error_str
        or 'validation failed' in error_str
    ):
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_CORRUPTED',
                    failure_reason='PDF_CORRUPTED',
                    failure_message='PDF file is corrupted and could not be repaired',
                    failure_details={'error': str(e), 'document_key': document_key},
                )
            )

        logger.exception(
            'pdf_corrupted_permanent_failure',
            document_key=document_key,
            error=str(e),
            task_id=task_request_id,
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'PDF file is corrupted',
            'permanent_failure': True,
        }

    # Unsupported format
    if 'unsupported' in error_str or 'not supported' in error_str:
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_UNSUPPORTED',
                    failure_reason='UNSUPPORTED_FORMAT',
                    failure_message='File format is not supported',
                    failure_details={'error': str(e), 'document_key': document_key},
                )
            )

        logger.exception(
            'unsupported_format_permanent_failure',
            document_key=document_key,
            error=str(e),
            task_id=task_request_id,
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Unsupported file format',
            'permanent_failure': True,
        }

    # File too large
    if 'too large' in error_str or 'size' in error_str or 'timeout' in error_str:
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_TOO_LARGE',
                    failure_reason='FILE_TOO_LARGE',
                    failure_message='File is too large to process',
                    failure_details={'error': str(e), 'document_key': document_key},
                )
            )

        logger.exception(
            'file_too_large_permanent_failure',
            document_key=document_key,
            error=str(e),
            task_id=task_request_id,
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'File is too large',
            'permanent_failure': True,
        }

    # Generic processing error
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='PROCESSING_ERROR',
                failure_message='Document processing failed',
                failure_details={'error': str(e), 'document_key': document_key},
            )
        )

    # Check retry eligibility
    can_retry = True
    if document_id:
        can_retry = run_async(_check_and_increment_retry(document_id))

    if not can_retry:
        logger.exception(
            'processing_max_retries_exceeded',
            document_key=document_key,
            error=str(e),
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Max retries exceeded',
            'permanent_failure': True,
        }

    logger.warning(
        'processing_error_retrying',
        document_key=document_key,
        error=str(e),
        task_id=task_request_id,
    )
    return None  # Signal to retry


def _handle_core_api_error(
    e: CoreAPIError,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
) -> dict[str, Any] | None:
    """
    Handle Core API errors during document processing.

    Args:
        e: Core API error
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID

    Returns:
        Error response dict if max retries exceeded, None if should retry
    """
    _update_child_job_status_sync(
        child_job_id,
        'FAILED',
        failure_reason='CORE_API_ERROR',
        failure_message='Core API error during processing',
        failure_details={'error': str(e), 'document_key': document_key},
    )

    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='CORE_API_ERROR',
                failure_message='Core API error during processing',
                failure_details={'error': str(e), 'document_key': document_key},
            )
        )

    logger.exception(
        'document_processing_failed',
        document_key=document_key,
        error=str(e),
        task_id=task_request_id,
    )

    # Check retry eligibility
    can_retry = True
    if document_id:
        can_retry = run_async(_check_and_increment_retry(document_id))

    if not can_retry:
        logger.exception(
            'core_api_error_max_retries_exceeded',
            document_key=document_key,
            error=str(e),
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Max retries exceeded',
            'permanent_failure': True,
        }

    return None  # Signal to retry


def _handle_generic_processing_error(
    e: Exception,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
) -> None:
    """
    Handle generic errors during document processing.

    Args:
        e: Exception
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID
    """
    _update_child_job_status_sync(
        child_job_id,
        'FAILED',
        failure_reason='UNKNOWN_ERROR',
        failure_message='Unexpected error during document processing',
        failure_details={
            'error': str(e),
            'error_type': type(e).__name__,
            'document_key': document_key,
        },
    )

    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='UNKNOWN_ERROR',
                failure_message='Unexpected error during document processing',
                failure_details={
                    'error': str(e),
                    'error_type': type(e).__name__,
                    'document_key': document_key,
                },
            )
        )

    logger.exception(
        'document_processing_error',
        document_key=document_key,
        error=str(e),
        task_id=task_request_id,
    )


def _handle_embedding_value_error(
    e: ValueError,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
    parent_job_id: str | None = None,
) -> dict[str, Any] | None:
    """
    Handle ValueError during document embedding.

    Args:
        e: ValueError
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID
        parent_job_id: Optional parent job ID

    Returns:
        Error response dict if permanent failure, None if should raise/retry
    """
    error_str = str(e).lower()

    # Configuration error - don't mark document as failed
    if 'api key' in error_str:
        logger.exception(
            'embedding_configuration_error',
            document_key=document_key,
            error=str(e),
            task_id=task_request_id,
        )
        _safe_update_job_status(
            child_job_id,
            'FAILED',
            context='after_configuration_error',
            log_level='critical',
            raise_on_error=True,
            failure_reason='CONFIGURATION_ERROR',
            failure_message='Embedding API key configuration error',
            failure_details={'error': str(e), 'document_key': document_key},
            original_error=str(e),
        )
        _safe_update_job_status(
            parent_job_id,
            'FAILED',
            context='after_configuration_error',
            log_level='critical',
            raise_on_error=False,
            failure_reason='CONFIGURATION_ERROR',
            failure_message='Embedding API key configuration error',
            failure_details={'error': str(e), 'document_key': document_key},
        )
        return None  # Signal to raise

    # Empty content error
    if 'empty content' in error_str:
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_PROCESSING',
                    failure_reason='EMPTY_CONTENT',
                    failure_message='Document has no extractable content for embedding',
                    failure_details={'error': str(e), 'document_key': document_key},
                )
            )

        logger.exception(
            'document_empty_content_permanent_failure',
            document_key=document_key,
            error=str(e),
            task_id=task_request_id,
        )
        _safe_update_job_status(
            child_job_id,
            'FAILED',
            context='after_empty_content_error',
            log_level='critical',
            raise_on_error=True,
            failure_reason='EMPTY_CONTENT',
            failure_message='Document has no extractable content for embedding',
            failure_details={'error': str(e), 'document_key': document_key},
            original_error=str(e),
        )
        _safe_update_job_status(
            parent_job_id,
            'FAILED',
            context='after_empty_content_error',
            log_level='critical',
            raise_on_error=False,
            failure_reason='EMPTY_CONTENT',
            failure_message='Document has no extractable content for embedding',
            failure_details={'error': str(e), 'document_key': document_key},
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Document has no content',
            'permanent_failure': True,
        }

    # Other ValueError - mark as embedding failure
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_EMBEDDING',
                failure_reason='VALIDATION_ERROR',
                failure_message='Embedding validation error',
                failure_details={'error': str(e), 'document_key': document_key},
            )
        )

    logger.exception(
        'embedding_validation_error',
        document_key=document_key,
        error=str(e),
        task_id=task_request_id,
    )
    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context='after_validation_error',
        log_level='critical',
        raise_on_error=True,
        failure_reason='VALIDATION_ERROR',
        failure_message='Embedding validation error',
        failure_details={'error': str(e), 'document_key': document_key},
        original_error=str(e),
    )
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context='after_validation_error',
        log_level='critical',
        raise_on_error=False,
        failure_reason='VALIDATION_ERROR',
        failure_message='Embedding validation error',
        failure_details={'error': str(e), 'document_key': document_key},
    )
    return None  # Signal to raise


def _handle_embedding_generic_error(
    e: Exception,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
    parent_job_id: str | None = None,
) -> dict[str, Any] | None:
    """
    Handle generic errors during document embedding.

    Args:
        e: Exception
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID
        parent_job_id: Optional parent job ID

    Returns:
        Error response dict if max retries exceeded, None if should retry
    """
    error_str = str(e).lower()

    # Categorize errors and mark document as failed
    if 'weaviate' in error_str or 'vector' in error_str or 'db' in error_str:
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_EMBEDDING',
                    failure_reason='VECTOR_DB_ERROR',
                    failure_message='Failed to store embeddings in vector database',
                    failure_details={
                        'error': str(e),
                        'error_type': type(e).__name__,
                        'document_key': document_key,
                    },
                )
            )
    elif 'voyage' in error_str or 'embedding' in error_str:
        if document_id:
            run_async(
                _mark_document_failed(
                    document_id=document_id,
                    failure_status='FAILED_EMBEDDING',
                    failure_reason='EMBEDDING_SERVICE_ERROR',
                    failure_message='Embedding service failed to generate embeddings',
                    failure_details={
                        'error': str(e),
                        'error_type': type(e).__name__,
                        'document_key': document_key,
                    },
                )
            )
    elif document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_EMBEDDING',
                failure_reason='UNKNOWN_ERROR',
                failure_message='Unexpected error during document embedding',
                failure_details={
                    'error': str(e),
                    'error_type': type(e).__name__,
                    'document_key': document_key,
                },
            )
        )

    # Determine failure reason for the job status update
    if 'weaviate' in error_str or 'vector' in error_str or 'db' in error_str:
        job_failure_reason = 'VECTOR_DB_ERROR'
        job_failure_message = 'Failed to store embeddings in vector database'
    elif 'voyage' in error_str or 'embedding' in error_str:
        job_failure_reason = 'EMBEDDING_SERVICE_ERROR'
        job_failure_message = 'Embedding service failed to generate embeddings'
    else:
        job_failure_reason = 'UNKNOWN_ERROR'
        job_failure_message = 'Unexpected error during document embedding'

    logger.exception(
        'document_embedding_error',
        document_key=document_key,
        error=str(e),
        task_id=task_request_id,
    )
    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context='after_embedding_error',
        log_level='critical',
        raise_on_error=True,
        failure_reason=job_failure_reason,
        failure_message=job_failure_message,
        failure_details={
            'error': str(e),
            'error_type': type(e).__name__,
            'document_key': document_key,
        },
        original_error=str(e),
    )
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context='after_embedding_error',
        log_level='critical',
        raise_on_error=False,
        failure_reason=job_failure_reason,
        failure_message=job_failure_message,
        failure_details={
            'error': str(e),
            'error_type': type(e).__name__,
            'document_key': document_key,
        },
    )

    # Check retry eligibility
    can_retry = True
    if document_id:
        can_retry = run_async(_check_and_increment_retry(document_id))

    if not can_retry:
        logger.exception(
            'embedding_max_retries_exceeded',
            document_key=document_key,
            error=str(e),
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Max retries exceeded',
            'permanent_failure': True,
        }

    return None  # Signal to retry


def _check_large_pdf_for_chord(
    temp_file_path: str,
) -> int:
    """Check if a downloaded file is a large PDF that needs chord-based processing.

    Args:
        temp_file_path: Path to the downloaded file

    Returns:
        Page count if large PDF (> threshold), 0 otherwise
    """
    file_ext = Path(temp_file_path).suffix.lower()
    if file_ext != '.pdf':
        return 0

    try:
        page_count = get_pdf_page_count(temp_file_path)
    except Exception:
        return 0

    if page_count > settings.PDF_LARGE_THRESHOLD:
        return page_count
    return 0


@celery_app.task(
    bind=True,
    name='tasks.process_document',
    max_retries=3,
    default_retry_delay=60,
)
def process_document_task(
    self,
    document_key: str,
    document_url: str,
    processing_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict[str, Any]:
    """
    Process a document asynchronously with Docling.

    For large PDFs (exceeding PDF_LARGE_THRESHOLD pages), dispatches a Celery
    chord for parallel batch processing - each batch runs in its own task with
    tight time limits, and a callback merges results and uploads to S3.

    For small documents, processes inline (download -> Docling -> upload).

    Uses idempotency token to prevent duplicate processing on retry.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        processing_options: Optional processing configuration
        parent_job_id: Optional parent ServiceJob ID for tracking
        child_job_id: Optional child ServiceJob ID for status updates
        document_id: Optional document ID for job creation
        organization_id: Optional organization ID for job creation
        filename: Optional filename for job description
        idempotency_token: Optional token for deduplication (generated if not provided)

    Returns:
        Processing result dictionary
    """
    processing_options = processing_options or {}

    # Generate idempotency token using child_job_id (stable across SQS redeliveries)
    # instead of Celery task ID (unique per task, useless for dedup)
    if not idempotency_token:
        idempotency_token = (
            f'process_doc:{document_key}:{child_job_id or self.request.id}'
        )

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        idempotency_token=idempotency_token,
    )

    with document_processing_trace(
        document_id=document_id,
        document_key=document_key,
        organization_id=organization_id,
        filename=filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        stage='orchestrator',
    ):
        # Distributed lock: prevent duplicate processing from SQS redelivery.
        # SQS standard queues guarantee at-least-once delivery, so the same message
        # can arrive multiple times. Only the first task to acquire the lock proceeds.
        if not _acquire_processing_lock(child_job_id, self.request.id):
            return {
                'success': True,
                'document_key': document_key,
                'message': 'Duplicate task skipped - already being processed by another worker',
                'deduplicated': True,
            }

        # Check if this operation was already completed
        existing_result = run_async(_check_idempotency_token(idempotency_token))
        if existing_result:
            logger.info(
                'document_processing_already_completed',
                document_key=document_key,
                idempotency_token=idempotency_token,
            )
            return existing_result

        # Update child job to IN_PROGRESS (idempotent)
        _update_child_job_status_sync(child_job_id, 'IN_PROGRESS')

        temp_file_path = None

        try:
            # Step 1: Download the document via fresh signed URL (avoids pre-signed URL expiry/issues)
            temp_file_path = run_async(_download_via_signed_url(document_key))
            logger.info('document_downloaded', document_key=document_key)
            _heartbeat_job(child_job_id)

            # Step 2: Check if large PDF → dispatch chord for parallel processing
            large_pdf_pages = _check_large_pdf_for_chord(temp_file_path)
            if large_pdf_pages:
                return _dispatch_large_pdf_chord(
                    temp_file_path=temp_file_path,
                    page_count=large_pdf_pages,
                    document_key=document_key,
                    parent_job_id=parent_job_id,
                    child_job_id=child_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                    idempotency_token=idempotency_token,
                )

            # Step 3: Small document → dispatch to GPU queue
            gpu_result = process_document_gpu_task.apply_async(
                kwargs={
                    'document_key': document_key,
                    'parent_job_id': parent_job_id,
                    'child_job_id': child_job_id,
                    'document_id': document_id,
                    'organization_id': organization_id,
                    'filename': filename,
                    'idempotency_token': idempotency_token,
                },
            )

            logger.info(
                'document_dispatched_to_gpu_queue',
                document_key=document_key,
                gpu_task_id=gpu_result.id,
            )

            return {  # noqa: TRY300
                'success': True,
                'document_key': document_key,
                'message': 'Document dispatched to GPU queue for processing',
                'gpu_task_id': gpu_result.id,
            }

        except httpx.HTTPStatusError as e:
            error_response = _handle_http_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                return error_response
            _release_processing_lock(child_job_id, self.request.id)
            raise self.retry(exc=e) from e

        except RuntimeError as e:
            error_response = _handle_runtime_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                return error_response
            _release_processing_lock(child_job_id, self.request.id)
            raise self.retry(exc=e) from e

        except CoreAPIError as e:
            error_response = _handle_core_api_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                return error_response
            _release_processing_lock(child_job_id, self.request.id)
            raise self.retry(exc=e) from e

        except Exception as e:
            _handle_generic_processing_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            raise

        finally:
            # Always clean up temp file — GPU worker will re-download via signed URL.
            # Chord batch files are uploaded to S3 before this point.
            cleanup_temp_file(temp_file_path, 'temp_document')
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.process_document_gpu',
    max_retries=3,
    default_retry_delay=60,
)
def process_document_gpu_task(
    self,
    document_key: str,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict[str, Any]:
    """Process a single document with Docling on a GPU worker.

    Runs on the gpu queue (EC2 GPU instance). Downloads the document via a
    fresh signed URL from Core API (eliminates URL expiration), processes
    with Docling, and uploads the result to S3.

    Called by the orchestrator (process_document_task) for small documents
    that don't need batch splitting.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_key: S3 key of the document to process
        parent_job_id: Optional parent ServiceJob ID
        child_job_id: Optional child ServiceJob ID for status updates
        document_id: Optional document ID
        organization_id: Optional organization ID
        filename: Optional filename
        idempotency_token: Optional idempotency token for deduplication

    Returns:
        Processing result dictionary
    """
    logger.info(
        'gpu_processing_document',
        document_key=document_key,
        task_id=self.request.id,
        child_job_id=child_job_id,
    )

    with document_processing_trace(
        document_id=document_id,
        document_key=document_key,
        organization_id=organization_id,
        filename=filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        stage='gpu_worker',
    ):
        temp_file_path = None
        try:
            # Download the document via fresh signed URL
            temp_file_path = run_async(_download_via_signed_url(document_key))
            _heartbeat_job(child_job_id)

            # Process with Docling (GPU-accelerated)
            docling_result = process_with_docling(temp_file_path)

            # Upload result to S3 via Core API
            result = run_async(
                complete_and_upload_document(
                    document_key=document_key,
                    docling_result=docling_result,
                    parent_job_id=parent_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                )
            )
            validate_result(result)

        except httpx.HTTPStatusError as e:
            error_response = _handle_http_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                _safe_update_job_status(
                    parent_job_id,
                    'FAILED',
                    context='gpu_http_error',
                    raise_on_error=False,
                    document_key=document_key,
                )
                return error_response
            raise self.retry(exc=e) from e

        except RuntimeError as e:
            error_response = _handle_runtime_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                _safe_update_job_status(
                    parent_job_id,
                    'FAILED',
                    context='gpu_runtime_error',
                    raise_on_error=False,
                    document_key=document_key,
                )
                return error_response
            raise self.retry(exc=e) from e

        except CoreAPIError as e:
            error_response = _handle_core_api_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                _safe_update_job_status(
                    parent_job_id,
                    'FAILED',
                    context='gpu_core_api_error',
                    raise_on_error=False,
                    document_key=document_key,
                )
                return error_response
            raise self.retry(exc=e) from e

        except Exception as e:
            _handle_generic_processing_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            _safe_update_job_status(
                parent_job_id,
                'FAILED',
                context='gpu_generic_error',
                raise_on_error=False,
                document_key=document_key,
            )
            raise

        else:
            _update_child_job_status_sync(child_job_id, 'COMPLETED')
            _update_child_job_status_sync(parent_job_id, 'COMPLETED')

            success_response = {
                'success': True,
                'document_key': document_key,
                'message': 'Document processed successfully on GPU',
                'core_api_response': result,
            }

            if idempotency_token:
                run_async(
                    _store_idempotency_token(
                        idempotency_token,
                        success_response,
                        operation_type='process_document',
                        resource_id=document_id or document_key,
                    )
                )

            return success_response

        finally:
            _force_release_processing_lock(child_job_id)
            cleanup_temp_file(temp_file_path, 'gpu_temp_document')
            langfuse_flush()


def _resolve_existing_chunks(
    document_id: str,
    organization_id: str,
    resume: bool,
) -> set[str]:
    """Handle existing chunks: fetch IDs when resuming, delete otherwise."""
    from app.services.business_logic.document_embedder import (
        delete_document_from_weaviate,
        get_existing_chunk_ids_from_weaviate,
    )

    if resume:
        existing = run_async(
            get_existing_chunk_ids_from_weaviate(document_id, organization_id)
        )
        logger.info(
            'resume_mode_existing_chunks',
            document_id=document_id,
            existing_chunk_count=len(existing),
        )
        return existing

    try:
        run_async(delete_document_from_weaviate(document_id, organization_id))
    except Exception as e:
        logger.exception(
            'failed_to_delete_existing_chunks_continuing',
            document_id=document_id,
            error=str(e),
        )
    return set()


def _load_and_split_chunks(
    file_path: str,
    document_id: str,
    embedding_options: dict[str, Any],
    existing_chunk_ids: set[str],
    resume: bool,
    filename: str | None = None,
    original_filename: str | None = None,
    organization_id: str = '',
) -> tuple[list[Any], list[Any]]:
    """Load docling JSON, chunk, split by level, and filter already-embedded chunks."""
    from app.services.business_logic.document_embedder import chunk_docling_document
    from app.services.business_logic.metadata_extractor import extract_document_metadata
    from app.services.business_logic.patterns import (
        CHUNK_LEVEL_DOCUMENT,
        CHUNK_LEVEL_SECTION,
        CHUNK_LEVEL_TEXT,
    )

    docling_json = load_docling_json(file_path)

    # Use original_filename if provided, otherwise fall back to filename
    effective_filename = original_filename or filename

    # Fix filename if it has a .json extension (from Docling JSON S3 key)
    if effective_filename and effective_filename.lower().endswith('.json'):
        stem = Path(effective_filename).stem
        # Infer original extension from Docling JSON content type
        metadata_dict = docling_json.get('metadata', {})
        is_excel = 'sheets' in metadata_dict or 'sheet_names' in metadata_dict
        ext = '.xlsx' if is_excel else '.pdf'
        effective_filename = f'{stem}{ext}'

    # Phase 2: Regex structural extraction (tax_year, EIN, jurisdiction, form)
    structural_hint = None
    if settings.ENABLE_REGEX_STRUCTURAL_EXTRACTION:
        from app.services.business_logic.regex_metadata_extractor import (
            extract_structural_metadata,
        )

        structural_hint = extract_structural_metadata(docling_json, effective_filename)

    # Phase 4: Document-type classification
    doc_category = 'tax_return'  # Default for backward compatibility
    if settings.ENABLE_DOC_TYPE_CLASSIFIER:
        from app.services.business_logic.document_classifier import classify_document

        classification = run_async(classify_document(docling_json, effective_filename))
        doc_category = classification.doc_category

    # Extract document metadata using LLM, anchored by regex results
    metadata = run_async(
        extract_document_metadata(
            docling_json, effective_filename, structural_hint=structural_hint
        )
    )
    if effective_filename:
        metadata.original_filename = effective_filename

    # Refine doc_category using P0's document_category (if routing enabled)
    from app.services.business_logic.document_router import classify_document_track

    doc_category = classify_document_track(metadata, classifier_category=doc_category)

    # Resolve entity references via Core API alias system
    if organization_id and metadata.entity_references:
        from app.services.business_logic.entity_resolver import (
            resolve_entity_references,
        )

        try:
            run_async(resolve_entity_references(metadata, organization_id, document_id))
        except Exception:
            logger.warning(
                'entity_resolution_failed_continuing',
                document_id=document_id,
                entity_refs_count=len(metadata.entity_references),
            )

    chunks = run_async(
        chunk_docling_document(
            docling_json=docling_json,
            document_id=document_id,
            target_tokens=embedding_options.get(
                'target_tokens', settings.CHUNK_TARGET_TOKENS
            ),
            overlap_tokens=embedding_options.get(
                'overlap_tokens', settings.CHUNK_OVERLAP_TOKENS
            ),
            metadata=metadata,
            doc_category=doc_category,
        )
    )

    non_embeddable = [
        c
        for c in chunks
        if c.chunk_level in (CHUNK_LEVEL_DOCUMENT, CHUNK_LEVEL_SECTION)
    ]
    embeddable = [c for c in chunks if c.chunk_level == CHUNK_LEVEL_TEXT]

    logger.info(
        'chunks_split_for_embedding',
        document_id=document_id,
        non_embeddable=len(non_embeddable),
        embeddable=len(embeddable),
    )

    if resume and existing_chunk_ids:
        embeddable = [c for c in embeddable if c.chunk_id not in existing_chunk_ids]
        non_embeddable = [
            c for c in non_embeddable if c.chunk_id not in existing_chunk_ids
        ]
        logger.info(
            'resume_filtered_chunks',
            document_id=document_id,
            embeddable_remaining=len(embeddable),
            non_embeddable_remaining=len(non_embeddable),
        )

    return embeddable, non_embeddable


@celery_app.task(
    bind=True,
    name='tasks.embed_document',
    max_retries=3,
    default_retry_delay=60,
    time_limit=3600,
    soft_time_limit=3300,
)
def embed_document_task(
    self,
    document_id: str,
    document_key: str,
    document_url: str,
    organization_id: str,
    embedding_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    sharepoint_site_id: str | None = None,  # noqa: ARG001
    filename: str | None = None,
    original_filename: str | None = None,
    resume: bool = False,
) -> dict[str, Any]:
    """
    Orchestrator task for document embedding using fan-out chord pattern.

    Downloads and chunks the document, then dispatches parallel batch sub-tasks
    via a Celery chord. The chord callback marks the job COMPLETED or FAILED.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_id: Unique document identifier
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        organization_id: Organization ID (used as tenant)
        embedding_options: Optional embedding configuration
        parent_job_id: Optional parent ServiceJob ID for tracking
        child_job_id: Optional child ServiceJob ID for status updates
        sharepoint_site_id: Optional SharePoint site ID (not all documents are from SharePoint)
        filename: Optional filename for job description
        original_filename: Optional original filename of the uploaded document
        resume: If True, skip chunks already in Weaviate

    Returns:
        Orchestrator result dictionary with chord metadata
    """
    from app.services.business_logic.document_embedder import (
        insert_chunks_to_vector_db,
        serialize_chunk,
    )
    from app.services.weaviate_client import (
        create_weaviate_client,
        ensure_tenant_exists,
        wait_for_shard_ready,
    )

    embedding_options = embedding_options or {}

    logger.info(
        'embedding_document_orchestrator',
        document_id=document_id,
        document_key=document_key,
        document_url=document_url,
        organization_id=organization_id,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        filename=filename,
        resume=resume,
    )

    with document_embedding_trace(
        document_id=document_id,
        organization_id=organization_id,
        document_key=document_key,
        filename=filename,
        original_filename=original_filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        resume=resume,
        stage='orchestrator',
    ):
        # Distributed lock: prevent duplicate processing from SQS redelivery
        if not _acquire_processing_lock(child_job_id, self.request.id):
            return {
                'success': True,
                'document_key': document_key,
                'message': 'Duplicate task skipped - already being processed by another worker',
                'deduplicated': True,
            }

        # Update child job to IN_PROGRESS (non-critical, continue on failure)
        _safe_update_job_status(
            child_job_id, 'IN_PROGRESS', context='to_in_progress', log_level='exception'
        )

        try:
            # Step 1: Handle existing chunks based on resume flag
            existing_chunk_ids = _resolve_existing_chunks(
                document_id, organization_id, resume
            )
            _heartbeat_job(child_job_id)

            # Step 2: Download document via fresh signed URL (avoids pre-signed URL expiry/issues)
            file_path = run_async(_download_via_signed_url(document_key))
            _heartbeat_job(child_job_id)

            try:
                # Steps 3-6: Load, chunk, split, and filter
                embeddable_chunks, non_embeddable_chunks = _load_and_split_chunks(
                    file_path,
                    document_id,
                    embedding_options,
                    existing_chunk_ids,
                    resume,
                    filename=filename,
                    original_filename=original_filename,
                    organization_id=organization_id,
                )

                # Step 6.5: Ensure Weaviate tenant exists and shard is warm
                # before ANY inserts (non-embeddable) or chord dispatch.
                # This is the sole serialized gate — chord workers and the
                # non-embeddable insert path skip tenant creation entirely.
                wv_client = create_weaviate_client()
                try:
                    _collection = wv_client.collections.get(
                        settings.WEAVIATE_COLLECTION_NAME
                    )
                    ensure_tenant_exists(_collection, organization_id)

                    # Block until shard is queryable; if it never warms up,
                    # retrying the whole task is the only sane option.
                    if not wait_for_shard_ready(_collection, organization_id):
                        msg = f'Weaviate shard for tenant {organization_id} never became ready after warmup retries'
                        raise RuntimeError(msg)
                finally:
                    wv_client.close()
                _heartbeat_job(child_job_id)

                # Step 7: Insert non-embeddable chunks directly into Weaviate
                # Non-fatal: L0/L1 are context-only; failure must not abort L2 dispatch.
                if non_embeddable_chunks:
                    try:
                        run_async(
                            insert_chunks_to_vector_db(
                                non_embeddable_chunks, organization_id
                            )
                        )
                    except Exception as _non_embed_err:
                        logger.exception(
                            'non_embeddable_chunk_insert_failed_continuing',
                            error=str(_non_embed_err),
                            document_id=document_id,
                            non_embeddable_count=len(non_embeddable_chunks),
                        )
                    _heartbeat_job(child_job_id)

                # Step 8: If no embeddable chunks remain, mark job COMPLETED and return
                if not embeddable_chunks:
                    logger.info(
                        'no_embeddable_chunks_remaining',
                        document_id=document_id,
                        resume=resume,
                    )
                    _safe_update_job_status(
                        child_job_id,
                        'COMPLETED',
                        context='no_embeddable_chunks',
                        log_level='critical',
                        raise_on_error=True,
                        document_id=document_id,
                    )
                    _safe_update_job_status(
                        parent_job_id,
                        'COMPLETED',
                        context='no_embeddable_chunks',
                        log_level='critical',
                        raise_on_error=False,
                        document_id=document_id,
                    )
                    _release_processing_lock(child_job_id, self.request.id)
                    return {
                        'success': True,
                        'document_key': document_key,
                        'message': 'No embeddable chunks to process (all already embedded)',
                    }

                # Step 9: Serialize and batch embeddable chunks
                batch_size = settings.EMBEDDING_BATCH_SIZE
                if embeddable_chunks:
                    sample = embeddable_chunks[0]
                    logger.info(
                        'pre_serialize_debug',
                        jurisdictions=sample.jurisdictions,
                        resolved_entity_id=sample.resolved_entity_id,
                        document_category=sample.document_category,
                    )
                serialized_chunks = [serialize_chunk(c) for c in embeddable_chunks]
                batches = [
                    serialized_chunks[i : i + batch_size]
                    for i in range(0, len(serialized_chunks), batch_size)
                ]

                logger.info(
                    'dispatching_embedding_chord',
                    document_id=document_id,
                    total_embeddable=len(embeddable_chunks),
                    num_batches=len(batches),
                    batch_size=batch_size,
                )

                # Step 10: Dispatch Celery chord
                batch_tasks = group(
                    embed_chunk_batch_task.s(
                        chunk_dicts=batch,
                        organization_id=organization_id,
                        child_job_id=child_job_id,
                        document_id=document_id,
                    )
                    for batch in batches
                )

                callback = embedding_complete_callback.s(
                    document_id=document_id,
                    document_key=document_key,
                    child_job_id=child_job_id,
                    organization_id=organization_id,
                    parent_job_id=parent_job_id,
                )

                error_callback = embedding_chord_error_handler.s(
                    document_id=document_id,
                    document_key=document_key,
                    child_job_id=child_job_id,
                    parent_job_id=parent_job_id,
                )

                # link_error must be set on individual tasks, not on the chord callback
                batch_tasks = group(
                    task.set(link_error=[error_callback]) for task in batch_tasks.tasks
                )

                result = chord(batch_tasks)(callback)

                return {
                    'success': True,
                    'document_key': document_key,
                    'message': 'Embedding chord dispatched',
                    'chord_id': result.id,
                    'num_batches': len(batches),
                    'total_embeddable_chunks': len(embeddable_chunks),
                }

            finally:
                # Clean up the temporary file
                cleanup_temp_file(file_path, 'docling_json')

        except ValueError as e:
            error_response = _handle_embedding_value_error(
                e,
                document_key,
                document_id,
                self.request.id,
                child_job_id,
                parent_job_id,
            )
            _release_processing_lock(child_job_id, self.request.id)
            if error_response:
                return error_response
            raise

        except Exception as e:
            error_response = _handle_embedding_generic_error(
                e,
                document_key,
                document_id,
                self.request.id,
                child_job_id,
                parent_job_id,
            )
            _release_processing_lock(child_job_id, self.request.id)
            if error_response:
                return error_response
            raise

        finally:
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.embed_chunk_batch',
    max_retries=2,
    default_retry_delay=30,
    time_limit=settings.EMBEDDING_BATCH_TIME_LIMIT,
    soft_time_limit=settings.EMBEDDING_BATCH_SOFT_TIME_LIMIT,
)
def embed_chunk_batch_task(
    self,
    chunk_dicts: list[dict[str, Any]],
    organization_id: str,
    child_job_id: str | None = None,
    document_id: str | None = None,
) -> dict[str, Any]:
    """
    Embed and insert a batch of chunks (~20) into Weaviate.

    On transient failure: retries (up to 2 times).
    On permanent failure: returns failure dict instead of raising, to avoid
    unreliable chord error propagation with Redis backend.

    After a successful batch, sends a heartbeat to the parent embed job
    (child_job_id) to keep its updatedAt fresh, preventing the stale job
    detector from incorrectly failing legitimately running jobs.

    Args:
        self: Task instance (auto-injected when bind=True)
        chunk_dicts: List of serialized chunk dictionaries
        organization_id: Organization ID (used as tenant)
        child_job_id: Optional embed child job ID for heartbeat
        document_id: Optional document ID (used to join the parent document
            embedding Langfuse trace via deterministic trace_id)

    Returns:
        Result dictionary with success/failure status
    """
    from app.services.business_logic.document_embedder import embed_chunks_batch

    # Derive document_id from chunk dicts if it wasn't passed explicitly
    # so chord workers can join the parent document embedding trace.
    if not document_id and chunk_dicts:
        document_id = chunk_dicts[0].get('document_id')

    logger.info(
        'embed_chunk_batch_starting',
        batch_size=len(chunk_dicts),
        organization_id=organization_id,
        document_id=document_id,
        task_id=self.request.id,
    )

    with document_embedding_trace(
        document_id=document_id,
        organization_id=organization_id,
        child_job_id=child_job_id,
        stage='chunk_batch_worker',
        batch_size=len(chunk_dicts),
    ):
        try:
            result = run_async(embed_chunks_batch(chunk_dicts, organization_id))

            logger.info(
                'embed_chunk_batch_completed',
                batch_size=len(chunk_dicts),
                task_id=self.request.id,
                result=result,
            )

        except Exception as e:
            logger.exception(
                'embed_chunk_batch_failed',
                batch_size=len(chunk_dicts),
                task_id=self.request.id,
                error=str(e),
                retry_count=self.request.retries,
            )

            # Retry on transient failures
            if self.request.retries < self.max_retries:
                raise self.retry(exc=e) from e

            # After max retries, return failure dict instead of raising
            return {
                'success': False,
                'error': str(e),
                'error_type': type(e).__name__,
                'batch_size': len(chunk_dicts),
            }
        else:
            # Heartbeat the embed job to signal progress
            _heartbeat_job(child_job_id)
            return result
        finally:
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.embedding_complete_callback',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def embedding_complete_callback(
    self,
    batch_results: list[dict[str, Any]],
    document_id: str,
    document_key: str,
    child_job_id: str | None = None,
    organization_id: str | None = None,
    parent_job_id: str | None = None,
) -> dict[str, Any]:
    """
    Chord callback: receives results from all batch tasks.

    Checks all(r['success'] for r in batch_results):
    - All succeeded -> mark job COMPLETED
    - Any failed -> mark document FAILED_EMBEDDING, mark job FAILED

    Args:
        self: Task instance (auto-injected when bind=True)
        batch_results: List of result dicts from all batch tasks
        document_id: Document identifier
        document_key: Document key
        child_job_id: Optional child ServiceJob ID for status updates
        organization_id: Organization ID
        parent_job_id: Optional parent ServiceJob ID for status updates

    Returns:
        Callback result dictionary
    """
    logger.info(
        'embedding_complete_callback_received',
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        organization_id=organization_id,
        num_batches=len(batch_results),
        task_id=self.request.id,
    )

    all_succeeded = all(r.get('success', False) for r in batch_results)

    if all_succeeded:
        total_embedded = sum(r.get('embedded_count', 0) for r in batch_results)
        total_inserted = sum(r.get('inserted_count', 0) for r in batch_results)

        logger.info(
            'all_batches_succeeded',
            document_id=document_id,
            total_embedded=total_embedded,
            total_inserted=total_inserted,
        )

        _safe_update_job_status(
            child_job_id,
            'COMPLETED',
            context='after_successful_embedding',
            log_level='critical',
            raise_on_error=True,
            document_id=document_id,
            document_key=document_key,
            total_embedded=total_embedded,
        )

        # Update parent job to COMPLETED
        _safe_update_job_status(
            parent_job_id,
            'COMPLETED',
            context='after_successful_embedding',
            log_level='critical',
            raise_on_error=False,
            document_key=document_key,
        )

        _force_release_processing_lock(child_job_id)

        return {
            'success': True,
            'document_id': document_id,
            'document_key': document_key,
            'total_embedded': total_embedded,
            'total_inserted': total_inserted,
            'message': 'All embedding batches completed successfully',
        }

    # Some batches failed
    failed_batches = [r for r in batch_results if not r.get('success', False)]
    logger.error(
        'some_batches_failed',
        document_id=document_id,
        document_key=document_key,
        failed_count=len(failed_batches),
        total_batches=len(batch_results),
        failed_errors=[r.get('error', 'unknown') for r in failed_batches],
    )

    # Mark document as failed
    run_async(
        _mark_document_failed(
            document_id=document_id,
            failure_status='FAILED_EMBEDDING',
            failure_reason='BATCH_EMBEDDING_PARTIAL_FAILURE',
            failure_message=f'{len(failed_batches)}/{len(batch_results)} batches failed',
            failure_details={
                'failed_batches': failed_batches,
                'document_key': document_key,
            },
        )
    )

    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context='after_partial_batch_failure',
        log_level='critical',
        raise_on_error=True,
        failure_reason='BATCH_EMBEDDING_PARTIAL_FAILURE',
        failure_message=f'{len(failed_batches)}/{len(batch_results)} batches failed',
        failure_details={
            'failed_batches': failed_batches,
            'document_key': document_key,
        },
        document_id=document_id,
    )

    # Update parent job to FAILED
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context='after_partial_batch_failure',
        log_level='critical',
        raise_on_error=False,
        failure_reason='BATCH_EMBEDDING_PARTIAL_FAILURE',
        failure_message=f'{len(failed_batches)}/{len(batch_results)} batches failed',
        failure_details={
            'failed_batches': failed_batches,
            'document_key': document_key,
        },
    )

    _force_release_processing_lock(child_job_id)

    return {
        'success': False,
        'document_id': document_id,
        'document_key': document_key,
        'message': f'{len(failed_batches)}/{len(batch_results)} batches failed',
        'failed_batches': failed_batches,
    }


@celery_app.task(
    bind=True,
    name='tasks.embedding_chord_error_handler',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def embedding_chord_error_handler(
    self,
    request,
    exc,
    traceback,
    document_id: str = '',
    document_key: str = '',
    child_job_id: str | None = None,
    parent_job_id: str | None = None,
) -> dict[str, Any]:
    """
    Fallback error handler linked via link_error on the chord.

    Catches cases where a batch task crashes entirely (OOM, worker killed)
    rather than returning a failure dict.

    Args:
        self: Task instance (auto-injected when bind=True)
        request: Original task request
        exc: Exception that caused the failure
        traceback: Traceback string
        document_id: Document identifier
        document_key: Document key
        child_job_id: Optional child ServiceJob ID
        parent_job_id: Optional parent ServiceJob ID

    Returns:
        Error result dictionary
    """
    logger.critical(
        'embedding_chord_error_handler_invoked',
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        error=str(exc),
        failed_task_id=request.id,
        traceback=traceback,
        task_id=self.request.id,
    )

    # Mark document as failed
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_EMBEDDING',
                failure_reason='CHORD_CRASH',
                failure_message='Embedding chord task crashed',
                failure_details={
                    'error': str(exc),
                    'document_key': document_key,
                },
            )
        )

    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context='chord_error_handler',
        log_level='critical',
        raise_on_error=False,
        failure_reason='CHORD_CRASH',
        failure_message='Embedding chord task crashed',
        failure_details={
            'error': str(exc),
            'document_key': document_key,
        },
        document_id=document_id,
    )

    # Update parent job to FAILED
    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context='chord_error_handler',
        log_level='critical',
        raise_on_error=False,
        failure_reason='CHORD_CRASH',
        failure_message='Embedding chord task crashed',
        failure_details={
            'error': str(exc),
            'document_key': document_key,
        },
    )

    _force_release_processing_lock(child_job_id)

    return {
        'success': False,
        'document_id': document_id,
        'document_key': document_key,
        'error': str(exc),
        'message': 'Embedding chord crashed',
    }


# ---------------------------------------------------------------------------
# Document Processing Chord Tasks (parallel batch processing for large PDFs)
# ---------------------------------------------------------------------------


def _dispatch_large_pdf_chord(
    temp_file_path: str,
    page_count: int,
    document_key: str,
    parent_job_id: str | None,
    child_job_id: str | None,
    document_id: str | None,
    organization_id: str | None,
    filename: str | None,
    idempotency_token: str | None,
) -> dict[str, Any]:
    """Split a large PDF, upload batches to S3, and dispatch a chord to the gpu queue.

    Repairs the PDF, splits into batches, uploads each batch to S3 via Core API
    signed upload URLs, and dispatches a Celery chord where each batch task runs
    on the gpu queue. S3 keys (not URLs) are passed to batch tasks — GPU workers
    request fresh download URLs just-in-time to avoid expiration.

    Args:
        temp_file_path: Path to the downloaded PDF
        page_count: Total number of pages
        document_key: Document S3 key
        parent_job_id: Optional parent ServiceJob ID
        child_job_id: Optional child ServiceJob ID
        document_id: Optional document ID
        organization_id: Optional organization ID
        filename: Optional filename
        idempotency_token: Optional idempotency token

    Returns:
        Chord metadata dictionary
    """
    logger.info(
        'large_pdf_detected_dispatching_chord',
        document_key=document_key,
        page_count=page_count,
        batch_size=settings.PDF_BATCH_SIZE,
    )

    # Repair PDF upfront (skip validation — repair implicitly validates,
    # and qpdf --check times out on very large PDFs).
    repair_timeout = max(120, int(page_count * 0.15))
    repaired_pdf_path = repair_pdf(temp_file_path, timeout=repair_timeout)
    processing_path = repaired_pdf_path

    batch_paths: list[str] = []
    batch_s3_keys: list[str] = []

    try:
        # Calculate batch ranges
        batch_ranges = calculate_batch_ranges(page_count, settings.PDF_BATCH_SIZE)

        # Serialize batch_ranges as list of lists for JSON transport
        batch_ranges_serialized = [[s, e] for s, e in batch_ranges]

        # Pre-split the PDF into all batch files upfront
        split_timeout = max(120, int(page_count * 0.15))
        batch_paths = split_pdf_all_batches(
            processing_path, batch_ranges, timeout=split_timeout
        )

        # Upload each batch to S3 via signed upload URLs
        sanitized_key = document_key.replace('/', '_')
        batch_prefix = f'tmp/batches/{sanitized_key}/{child_job_id or "no-job"}'
        batch_s3_keys = run_async(_upload_batches_to_s3(batch_paths, batch_prefix))

        # Create batch sub-tasks with S3 keys (GPU workers download JIT)
        batch_tasks = group(
            process_document_batch_task.s(
                batch_s3_key=batch_s3_keys[idx],
                batch_index=idx,
                start_page=start_page,
                end_page=end_page,
                child_job_id=child_job_id,
            )
            for idx, (start_page, end_page) in enumerate(batch_ranges)
        )

        # Create callback for merging results and uploading (runs on default queue)
        callback = process_document_complete_callback.s(
            document_key=document_key,
            batch_ranges=batch_ranges_serialized,
            total_pages=page_count,
            batch_s3_keys=batch_s3_keys,
            parent_job_id=parent_job_id,
            child_job_id=child_job_id,
            document_id=document_id,
            organization_id=organization_id,
            filename=filename,
            idempotency_token=idempotency_token,
        )

        # Create error handler for chord crashes
        error_callback = process_document_chord_error_handler.s(
            document_key=document_key,
            document_id=document_id,
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            batch_s3_keys=batch_s3_keys,
        )

        # Attach error handler and stagger countdown to each batch task.
        # The countdown spaces out task starts so workers don't all try to
        # initialize Docling/EasyOCR models simultaneously (thundering herd).
        stagger = settings.DOCUMENT_BATCH_STAGGER_SECONDS
        batch_tasks_with_error = group(
            task.set(link_error=[error_callback], countdown=idx * stagger)
            for idx, task in enumerate(batch_tasks.tasks)
        )

        # Dispatch the chord
        chord_result = chord(batch_tasks_with_error)(callback)

        logger.info(
            'large_pdf_chord_dispatched',
            document_key=document_key,
            page_count=page_count,
            num_batches=len(batch_ranges),
            chord_id=chord_result.id,
        )

        return {
            'success': True,
            'document_key': document_key,
            'message': 'Document processing chord dispatched for large PDF',
            'chord_id': chord_result.id,
            'num_batches': len(batch_ranges),
            'total_pages': page_count,
        }
    except Exception:
        # Clean up local files and any S3 uploads that succeeded
        cleanup_temp_file(repaired_pdf_path, 'repaired_pdf_chord_dispatch_failed')
        for path in batch_paths:
            cleanup_temp_file(path, 'batch_file_chord_dispatch_failed')
        if batch_s3_keys:
            run_async(_delete_s3_batch_keys(batch_s3_keys))
        raise
    finally:
        # Always clean up local files — they've been uploaded to S3
        cleanup_temp_file(repaired_pdf_path, 'repaired_pdf_after_upload')
        for path in batch_paths:
            cleanup_temp_file(path, 'batch_file_after_upload')


@celery_app.task(
    bind=True,
    name='tasks.process_document_batch',
    max_retries=2,
    default_retry_delay=30,
    time_limit=settings.DOCUMENT_BATCH_TIME_LIMIT,
    soft_time_limit=settings.DOCUMENT_BATCH_SOFT_TIME_LIMIT,
)
def process_document_batch_task(
    self,
    batch_s3_key: str,
    batch_index: int,
    start_page: int,
    end_page: int,
    child_job_id: str | None = None,
) -> dict[str, Any]:
    """Process a PDF batch from S3 with Docling on GPU.

    Runs on the gpu queue (EC2 GPU instance). Downloads the batch PDF via a
    fresh signed URL from Core API (eliminates URL expiration), processes it
    with Docling, and returns the output.

    Args:
        self: Task instance (auto-injected when bind=True)
        batch_s3_key: S3 key of the pre-split batch PDF
        batch_index: Batch index for naming and logging
        start_page: First page in the original PDF (for logging)
        end_page: Last page in the original PDF (for logging)
        child_job_id: Optional parent job ID for heartbeat

    Returns:
        Result dictionary with batch_output on success, error on failure
    """
    logger.info(
        'process_document_batch_starting',
        batch_s3_key=batch_s3_key,
        batch_index=batch_index,
        start_page=start_page,
        end_page=end_page,
        task_id=self.request.id,
    )

    temp_file_path = None
    try:
        # Download batch PDF via fresh signed URL
        temp_file_path = run_async(
            _download_via_signed_url(batch_s3_key, f'batch_{batch_index}.pdf')
        )

        # Process with Docling (GPU-accelerated)
        batch_output = process_single_pdf_batch(
            batch_pdf_path=temp_file_path,
            batch_index=batch_index,
            start_page=start_page,
            end_page=end_page,
        )

        logger.info(
            'process_document_batch_completed',
            batch_index=batch_index,
            task_id=self.request.id,
        )

    except Exception as e:
        logger.exception(
            'process_document_batch_failed',
            batch_index=batch_index,
            batch_s3_key=batch_s3_key,
            task_id=self.request.id,
            error=str(e),
            retry_count=self.request.retries,
        )

        # Retry on transient failures
        if self.request.retries < self.max_retries:
            raise self.retry(exc=e) from e

        # After max retries, return failure dict
        return {
            'success': False,
            'batch_index': batch_index,
            'error': str(e),
            'error_type': type(e).__name__,
        }
    else:
        # Heartbeat the parent job to signal progress
        _heartbeat_job(child_job_id)

        return {
            'success': True,
            'batch_index': batch_index,
            'batch_output': batch_output,
        }
    finally:
        cleanup_temp_file(temp_file_path, 'gpu_batch_file')


@celery_app.task(
    bind=True,
    name='tasks.process_document_complete_callback',
    max_retries=3,
    default_retry_delay=10,
    time_limit=300,
    soft_time_limit=270,
)
def process_document_complete_callback(
    self,
    batch_results: list[dict[str, Any]],
    document_key: str,
    batch_ranges: list[list[int]],
    total_pages: int,
    batch_s3_keys: list[str] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict[str, Any]:
    """
    Chord callback: merge batch results, notify Core API, and upload to S3.

    Receives results from all batch tasks. If all succeeded, merges the Docling
    outputs with correct page numbers, notifies the Core API, and uploads to S3.
    If any batch failed, marks the document and job as failed.

    Args:
        self: Task instance (auto-injected when bind=True)
        batch_results: List of result dicts from all batch tasks
        document_key: Document S3 key
        batch_ranges: List of [start_page, end_page] ranges (JSON-serialized)
        total_pages: Total page count of the original PDF
        batch_s3_keys: S3 keys of temporary batch files (for cleanup)
        parent_job_id: Optional parent ServiceJob ID
        child_job_id: Optional child ServiceJob ID for status updates
        document_id: Optional document ID
        organization_id: Optional organization ID
        filename: Optional filename
        idempotency_token: Optional idempotency token for deduplication

    Returns:
        Callback result dictionary
    """
    logger.info(
        'process_document_complete_callback_received',
        document_key=document_key,
        num_batches=len(batch_results),
        total_pages=total_pages,
        child_job_id=child_job_id,
        task_id=self.request.id,
    )

    try:
        # Check if all batches succeeded
        all_succeeded = all(r.get('success', False) for r in batch_results)

        if not all_succeeded:
            failed_batches = [r for r in batch_results if not r.get('success', False)]
            logger.error(
                'document_processing_some_batches_failed',
                document_key=document_key,
                failed_count=len(failed_batches),
                total_batches=len(batch_results),
                failed_errors=[r.get('error', 'unknown') for r in failed_batches],
            )

            if document_id:
                run_async(
                    _mark_document_failed(
                        document_id=document_id,
                        failure_status='FAILED_PROCESSING',
                        failure_reason='BATCH_PROCESSING_PARTIAL_FAILURE',
                        failure_message=(
                            f'{len(failed_batches)}/{len(batch_results)} '
                            f'document processing batches failed'
                        ),
                        failure_details={
                            'failed_batches': failed_batches,
                            'document_key': document_key,
                        },
                    )
                )

            _safe_update_job_status(
                child_job_id,
                'FAILED',
                context='after_batch_processing_failure',
                log_level='critical',
                raise_on_error=False,
                failure_reason='BATCH_PROCESSING_PARTIAL_FAILURE',
                failure_message=(
                    f'{len(failed_batches)}/{len(batch_results)} '
                    f'document processing batches failed'
                ),
                failure_details={
                    'failed_batches': failed_batches,
                    'document_key': document_key,
                },
                document_key=document_key,
            )

            _safe_update_job_status(
                parent_job_id,
                'FAILED',
                context='after_batch_processing_failure',
                log_level='critical',
                raise_on_error=False,
                document_key=document_key,
            )

            return {
                'success': False,
                'document_key': document_key,
                'message': (
                    f'{len(failed_batches)}/{len(batch_results)} batches failed'
                ),
                'failed_batches': failed_batches,
            }

        # All batches succeeded - merge Docling outputs
        batch_outputs = [r['batch_output'] for r in batch_results]
        # Convert batch_ranges back to tuples (JSON serializes tuples as lists)
        batch_range_tuples = [(r[0], r[1]) for r in batch_ranges]

        merged_output = merge_docling_outputs(batch_outputs, batch_range_tuples)

        logger.info(
            'batch_outputs_merged_for_upload',
            document_key=document_key,
            total_texts=len(merged_output.get('texts', [])),
            total_tables=len(merged_output.get('tables', [])),
            total_pages_merged=len(merged_output.get('pages', [])),
        )

        # Complete and upload to S3
        try:
            result = run_async(
                complete_and_upload_document(
                    document_key=document_key,
                    docling_result=merged_output,
                    parent_job_id=parent_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                )
            )

            validate_result(result)
        except Exception as upload_exc:
            logger.exception(
                'document_chord_upload_failed',
                document_key=document_key,
                error=str(upload_exc),
                task_id=self.request.id,
            )

            if document_id:
                run_async(
                    _mark_document_failed(
                        document_id=document_id,
                        failure_status='FAILED_PROCESSING',
                        failure_reason='UPLOAD_FAILED',
                        failure_message='Failed to upload merged document after batch processing',
                        failure_details={
                            'error': str(upload_exc),
                            'document_key': document_key,
                            'total_pages': total_pages,
                        },
                    )
                )

            _safe_update_job_status(
                child_job_id,
                'FAILED',
                context='after_upload_failure',
                log_level='critical',
                raise_on_error=False,
                failure_reason='UPLOAD_FAILED',
                failure_message='Failed to upload merged document after batch processing',
                failure_details={
                    'error': str(upload_exc),
                    'document_key': document_key,
                    'total_pages': total_pages,
                },
                document_key=document_key,
            )

            _safe_update_job_status(
                parent_job_id,
                'FAILED',
                context='after_upload_failure',
                log_level='critical',
                raise_on_error=False,
                document_key=document_key,
            )

            return {
                'success': False,
                'document_key': document_key,
                'message': f'Upload failed after batch processing: {upload_exc}',
            }

        # Update child job to COMPLETED
        _safe_update_job_status(
            child_job_id,
            'COMPLETED',
            context='after_successful_batch_processing',
            log_level='critical',
            raise_on_error=True,
            document_key=document_key,
        )

        # Update parent job to COMPLETED
        _safe_update_job_status(
            parent_job_id,
            'COMPLETED',
            context='after_successful_batch_processing',
            log_level='critical',
            raise_on_error=False,
            document_key=document_key,
        )

        success_response = {
            'success': True,
            'document_key': document_key,
            'message': 'Large document processed and uploaded successfully',
            'total_pages': total_pages,
            'num_batches': len(batch_results),
            'core_api_response': result,
        }

        # Store idempotency token
        if idempotency_token:
            run_async(
                _store_idempotency_token(
                    idempotency_token,
                    success_response,
                    operation_type='process_document',
                    resource_id=document_id or document_key,
                )
            )

        return success_response

    finally:
        # Clean up temporary batch files from S3
        if batch_s3_keys:
            run_async(_delete_s3_batch_keys(batch_s3_keys))


@celery_app.task(
    bind=True,
    name='tasks.process_document_chord_error_handler',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def process_document_chord_error_handler(
    self,
    request,
    exc,
    traceback,
    document_key: str = '',
    document_id: str | None = None,
    child_job_id: str | None = None,
    parent_job_id: str | None = None,
    batch_s3_keys: list[str] | None = None,
) -> dict[str, Any]:
    """
    Fallback error handler for document processing chord crashes.

    Catches cases where a batch task crashes entirely (OOM, worker killed,
    SoftTimeLimitExceeded) rather than returning a failure dict. Marks the
    document and job as failed and cleans up temporary S3 batch files.

    Args:
        self: Task instance (auto-injected when bind=True)
        request: Original task request
        exc: Exception that caused the failure
        traceback: Traceback string
        document_key: Document S3 key
        document_id: Optional document ID
        child_job_id: Optional child ServiceJob ID
        batch_s3_keys: S3 keys of temporary batch files (for cleanup)

    Returns:
        Error result dictionary
    """
    logger.critical(
        'process_document_chord_error_handler_invoked',
        document_key=document_key,
        child_job_id=child_job_id,
        error=str(exc),
        failed_task_id=request.id,
        traceback=traceback,
        task_id=self.request.id,
    )

    # Mark document as failed
    if document_id:
        run_async(
            _mark_document_failed(
                document_id=document_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='CHORD_CRASH',
                failure_message='Document processing chord task crashed',
                failure_details={
                    'error': str(exc),
                    'document_key': document_key,
                },
            )
        )

    _safe_update_job_status(
        child_job_id,
        'FAILED',
        context='document_chord_error_handler',
        log_level='critical',
        raise_on_error=False,
        failure_reason='CHORD_CRASH',
        failure_message='Document processing chord task crashed',
        failure_details={
            'error': str(exc),
            'document_key': document_key,
        },
        document_key=document_key,
    )

    _safe_update_job_status(
        parent_job_id,
        'FAILED',
        context='document_chord_error_handler',
        log_level='critical',
        raise_on_error=False,
        document_key=document_key,
    )

    # Clean up temporary batch files from S3
    if batch_s3_keys:
        run_async(_delete_s3_batch_keys(batch_s3_keys))

    return {
        'success': False,
        'document_key': document_key,
        'error': str(exc),
        'message': 'Document processing chord crashed',
    }


@celery_app.task(
    bind=True,
    name='tasks.process_chat',
    max_retries=3,
    default_retry_delay=60,
)
def process_chat_task(
    self,
    message_id: str,
    conversation_id: str,
    user_id: str | None,
    message: str,
    organization_id: str,
    created_at: str,
    external_search_enabled: bool = False,
    agent_task_id: str | None = None,
) -> dict[str, Any]:
    """
    Process a chat message asynchronously.

    Args:
        self: Task instance (auto-injected when bind=True)
        message_id: Unique chat message ID
        conversation_id: Conversation ID (for fetching history)
        user_id: User identifier (None for agent-initiated chats)
        message: Chat message content
        organization_id: Organization ID (used as tenant)
        created_at: Message creation timestamp (ISO format)
        external_search_enabled: Whether to use external sources to supplement response
        agent_task_id: Agent task ID (set for agent-initiated chats)

    Returns:
        Chat processing result dictionary
    """
    from app.services.business_logic.chat_processor import process_chat

    logger.info(
        'processing_chat_task',
        message_id=message_id,
        conversation_id=conversation_id,
        user_id=user_id,
        agent_task_id=agent_task_id,
        message=message,
        organization_id=organization_id,
        created_at=created_at,
        external_search_enabled=external_search_enabled,
        task_id=self.request.id,
    )

    with chat_trace(
        message_id=message_id,
        conversation_id=conversation_id,
        user_id=user_id,
        organization_id=organization_id,
        agent_task_id=agent_task_id,
        external_search_enabled=external_search_enabled,
        message_preview=message[:200] if message else '',
    ):
        try:
            result = run_async(
                process_chat(
                    message_id=message_id,
                    conversation_id=conversation_id,
                    user_id=user_id,
                    agent_task_id=agent_task_id,
                    message=message,
                    organization_id=organization_id,
                    created_at=created_at,
                    external_search_enabled=external_search_enabled,
                )
            )

        except Exception as e:
            logger.exception(
                'chat_processing_error',
                message_id=message_id,
                conversation_id=conversation_id,
                error=str(e),
                task_id=self.request.id,
            )
            raise
        else:
            logger.info(
                'chat_processed_successfully',
                message_id=message_id,
                conversation_id=conversation_id,
                task_id=self.request.id,
            )

            return {
                'success': True,
                'message_id': message_id,
                'conversation_id': conversation_id,
                'user_id': user_id,
                'agent_task_id': agent_task_id,
                'message': 'Chat processed successfully',
                'result': result,
            }
        finally:
            langfuse_flush()
