"""Error categorization and unified error handling for Celery tasks."""

from http import HTTPStatus
from typing import Any

import httpx
import structlog

from app.core.exceptions import CoreAPIError
from app.services.tasks._helpers import (
    _check_retry_or_permanent_fail,
    _fail_both_jobs,
    _mark_document_failed,
    _update_child_job_status_sync,
    run_async,
)

logger = structlog.get_logger()


# ---------------------------------------------------------------------------
# Error categorization rules — maps error patterns to failure metadata.
# Each rule: (keywords, failure_reason, failure_message, failure_status, is_permanent)
# First matching rule wins.
# ---------------------------------------------------------------------------

_RUNTIME_ERROR_RULES: list[tuple[list[str], str, str, str, bool]] = [
    (
        ['pdf', 'corrupt'],
        'PDF_CORRUPTED',
        'PDF file is corrupted and could not be repaired',
        'FAILED_CORRUPTED',
        True,
    ),
    (
        ['pdf', 'invalid'],
        'PDF_CORRUPTED',
        'PDF file is corrupted and could not be repaired',
        'FAILED_CORRUPTED',
        True,
    ),
    (
        ['pdf', 'validation failed'],
        'PDF_CORRUPTED',
        'PDF file is corrupted and could not be repaired',
        'FAILED_CORRUPTED',
        True,
    ),
    (
        ['unsupported'],
        'UNSUPPORTED_FORMAT',
        'File format is not supported',
        'FAILED_UNSUPPORTED',
        True,
    ),
    (
        ['not supported'],
        'UNSUPPORTED_FORMAT',
        'File format is not supported',
        'FAILED_UNSUPPORTED',
        True,
    ),
    (
        ['too large'],
        'FILE_TOO_LARGE',
        'File is too large to process',
        'FAILED_TOO_LARGE',
        True,
    ),
    (
        ['size'],
        'FILE_TOO_LARGE',
        'File is too large to process',
        'FAILED_TOO_LARGE',
        True,
    ),
    (
        ['timeout'],
        'FILE_TOO_LARGE',
        'File is too large to process',
        'FAILED_TOO_LARGE',
        True,
    ),
]

_EMBEDDING_GENERIC_ERROR_RULES: list[tuple[list[str], str, str]] = [
    (['weaviate'], 'VECTOR_DB_ERROR', 'Failed to store embeddings in vector database'),
    (['vector'], 'VECTOR_DB_ERROR', 'Failed to store embeddings in vector database'),
    (['db'], 'VECTOR_DB_ERROR', 'Failed to store embeddings in vector database'),
    (
        ['voyage'],
        'EMBEDDING_SERVICE_ERROR',
        'Embedding service failed to generate embeddings',
    ),
    (
        ['embedding'],
        'EMBEDDING_SERVICE_ERROR',
        'Embedding service failed to generate embeddings',
    ),
]


def _match_error_rules(
    error_lower: str,
    rules: list[tuple[list[str], str, str, str, bool]],
) -> tuple[str, str, str, bool] | None:
    """Match error text against categorization rules. Returns first match."""
    for keywords, reason, message, status, permanent in rules:
        if all(kw in error_lower for kw in keywords):
            return reason, message, status, permanent
    return None


def _record_task_failure(
    *,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
    failure_reason: str,
    failure_message: str,
    failure_status: str,
    failure_details: dict[str, Any],
    log_event: str,
    parent_job_id: str | None = None,
) -> None:
    """Shared bookkeeping for task failures: update job status, mark document failed, and log."""
    if parent_job_id is not None:
        _fail_both_jobs(
            child_job_id,
            parent_job_id,
            context=log_event,
            failure_reason=failure_reason,
            failure_message=failure_message,
            failure_details=failure_details,
            original_error=failure_details.get('error'),
        )
    else:
        _update_child_job_status_sync(
            child_job_id,
            'FAILED',
            failure_reason=failure_reason,
            failure_message=failure_message,
            failure_details=failure_details,
        )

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

    logger.exception(
        log_event,
        document_key=document_key,
        error=failure_details.get('error'),
        task_id=task_request_id,
    )


def _handle_task_error(
    e: Exception,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
    parent_job_id: str | None = None,
) -> dict[str, Any] | None:
    """Unified error handler for document processing and embedding tasks.

    Categorizes the error, records the failure, and returns:
    - A permanent failure dict (don't retry)
    - None (caller should retry or re-raise)
    """
    error_str = str(e)
    error_lower = error_str.lower()
    is_embedding = parent_job_id is not None

    # --- HTTP errors (processing) ---
    if isinstance(e, httpx.HTTPStatusError):
        status_code = e.response.status_code
        if status_code == HTTPStatus.NOT_FOUND:
            reason, msg, fstatus = (
                'DOCUMENT_NOT_FOUND',
                'Document not found or URL expired (404)',
                'FAILED_UNSUPPORTED',
            )
        elif status_code == HTTPStatus.FORBIDDEN:
            reason, msg, fstatus = (
                'ACCESS_DENIED',
                'Access denied to document (403) — check S3/IAM permissions',
                'FAILED_UNSUPPORTED',
            )
        else:
            reason, msg, fstatus = (
                'HTTP_ERROR',
                f'HTTP error {status_code} during document download',
                'FAILED_PROCESSING',
            )

        _record_task_failure(
            document_key=document_key,
            document_id=document_id,
            task_request_id=task_request_id,
            child_job_id=child_job_id,
            failure_reason=reason,
            failure_message=msg,
            failure_status=fstatus,
            failure_details={
                'status_code': status_code,
                'error': error_str,
                'document_key': document_key,
            },
            log_event=f'document_{reason.lower()}_failure',
        )
        if status_code in (HTTPStatus.NOT_FOUND, HTTPStatus.FORBIDDEN):
            return {
                'success': False,
                'document_key': document_key,
                'error': msg,
                'permanent_failure': True,
            }
        return _check_retry_or_permanent_fail(
            document_id,
            document_key,
            error_str,
            'document_processing_max_retries_exceeded',
        )

    # --- RuntimeError (processing) ---
    if isinstance(e, RuntimeError) and not is_embedding:
        match = _match_error_rules(error_lower, _RUNTIME_ERROR_RULES)
        if match:
            reason, msg, fstatus, permanent = match
        else:
            reason, msg, fstatus, permanent = (
                'PROCESSING_ERROR',
                'Document processing failed',
                'FAILED_PROCESSING',
                False,
            )

        log_event = f'{reason.lower()}_failure'
        _record_task_failure(
            document_key=document_key,
            document_id=document_id,
            task_request_id=task_request_id,
            child_job_id=child_job_id,
            failure_reason=reason,
            failure_message=msg,
            failure_status=fstatus,
            failure_details={'error': error_str, 'document_key': document_key},
            log_event=log_event,
        )
        if permanent:
            return {
                'success': False,
                'document_key': document_key,
                'error': msg,
                'permanent_failure': True,
            }
        return _check_retry_or_permanent_fail(
            document_id, document_key, error_str, log_event
        )

    # --- CoreAPIError (processing) ---
    if isinstance(e, CoreAPIError) and not is_embedding:
        _record_task_failure(
            document_key=document_key,
            document_id=document_id,
            task_request_id=task_request_id,
            child_job_id=child_job_id,
            failure_reason='CORE_API_ERROR',
            failure_message='Core API error during processing',
            failure_status='FAILED_PROCESSING',
            failure_details={'error': error_str, 'document_key': document_key},
            log_event='document_processing_failed',
        )
        return _check_retry_or_permanent_fail(
            document_id, document_key, error_str, 'core_api_error_max_retries_exceeded'
        )

    # --- ValueError (embedding) ---
    if isinstance(e, ValueError) and is_embedding:
        if 'api key' in error_lower:
            _record_task_failure(
                document_key=document_key,
                document_id=None,
                task_request_id=task_request_id,
                child_job_id=child_job_id,
                parent_job_id=parent_job_id,
                failure_reason='CONFIGURATION_ERROR',
                failure_message='Embedding API key configuration error',
                failure_status='FAILED_PROCESSING',
                failure_details={'error': error_str, 'document_key': document_key},
                log_event='embedding_configuration_error',
            )
            return None
        if 'empty content' in error_lower:
            _record_task_failure(
                document_key=document_key,
                document_id=document_id,
                task_request_id=task_request_id,
                child_job_id=child_job_id,
                parent_job_id=parent_job_id,
                failure_reason='EMPTY_CONTENT',
                failure_message='Document has no extractable content for embedding',
                failure_status='FAILED_PROCESSING',
                failure_details={'error': error_str, 'document_key': document_key},
                log_event='document_empty_content_permanent_failure',
            )
            return {
                'success': False,
                'document_key': document_key,
                'error': 'Document has no content',
                'permanent_failure': True,
            }
        _record_task_failure(
            document_key=document_key,
            document_id=document_id,
            task_request_id=task_request_id,
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            failure_reason='VALIDATION_ERROR',
            failure_message='Embedding validation error',
            failure_status='FAILED_EMBEDDING',
            failure_details={'error': error_str, 'document_key': document_key},
            log_event='embedding_validation_error',
        )
        return None

    # --- Generic embedding error ---
    if is_embedding:
        matched = None
        for keywords, reason, msg in _EMBEDDING_GENERIC_ERROR_RULES:
            if all(kw in error_lower for kw in keywords):
                matched = (reason, msg)
                break
        if not matched:
            reason, msg = 'UNKNOWN_ERROR', 'Unexpected error during document embedding'
        else:
            reason, msg = matched

        _record_task_failure(
            document_key=document_key,
            document_id=document_id,
            task_request_id=task_request_id,
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            failure_reason=reason,
            failure_message=msg,
            failure_status='FAILED_EMBEDDING',
            failure_details={
                'error': error_str,
                'error_type': type(e).__name__,
                'document_key': document_key,
            },
            log_event='document_embedding_error',
        )
        return _check_retry_or_permanent_fail(
            document_id, document_key, error_str, 'embedding_max_retries_exceeded'
        )

    # --- Generic processing error (caller always re-raises) ---
    _record_task_failure(
        document_key=document_key,
        document_id=document_id,
        task_request_id=task_request_id,
        child_job_id=child_job_id,
        failure_reason='UNKNOWN_ERROR',
        failure_message='Unexpected error during document processing',
        failure_status='FAILED_PROCESSING',
        failure_details={
            'error': error_str,
            'error_type': type(e).__name__,
            'document_key': document_key,
        },
        log_event='document_processing_error',
    )
    return None
