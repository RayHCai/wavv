import asyncio
from http import HTTPStatus
from typing import Any
from urllib.parse import quote

import httpx
import structlog

from app.core.exceptions import CoreAPIError
from app.services.business_logic.chat_processor import process_chat
from app.services.business_logic.document_embedder import embed_document
from app.services.business_logic.document_processor import (
    process_document,
    validate_result,
)
from app.services.celery_app import celery_app
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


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


async def _update_job_status(job_id: str, status: str, max_retries: int = 5) -> None:
    """
    Update job status in Core API with retry logic.

    Args:
        job_id: ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
        max_retries: Maximum number of retry attempts

    Raises:
        Exception: If all retry attempts fail
    """
    last_exception = None

    for attempt in range(max_retries):
        try:
            core_api_client = CoreAPIClient()
            await core_api_client.patch(
                endpoint=f'/api/v1/jobs/{job_id}/status',
                data={'status': status},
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


def _update_child_job_status_sync(child_job_id: str | None, status: str) -> None:
    """
    Update child job status synchronously (wrapper for async function).

    Args:
        child_job_id: Optional child ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)

    Raises:
        Exception: If status update fails after all retries
    """
    if child_job_id:
        asyncio.run(_update_job_status(child_job_id, status))


def _safe_update_job_status(
    child_job_id: str | None,
    status: str,
    context: str,
    log_level: str = 'exception',
    raise_on_error: bool = False,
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
        **extra_context: Additional context to include in logs

    Raises:
        Exception: If raise_on_error=True and status update fails
    """
    if not child_job_id:
        return

    try:
        asyncio.run(_update_job_status(child_job_id, status))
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
    _update_child_job_status_sync(child_job_id, 'FAILED')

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
            asyncio.run(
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

    # Mark as processing failure for other HTTP errors
    if document_id:
        asyncio.run(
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
        can_retry = asyncio.run(_can_retry_document(document_id))
        if can_retry:
            asyncio.run(_increment_document_retry_count(document_id))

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
    _update_child_job_status_sync(child_job_id, 'FAILED')
    error_str = str(e).lower()

    # PDF corruption
    if 'pdf' in error_str and (
        'corrupt' in error_str
        or 'invalid' in error_str
        or 'validation failed' in error_str
    ):
        if document_id:
            asyncio.run(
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
            asyncio.run(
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
            asyncio.run(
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
        asyncio.run(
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
        can_retry = asyncio.run(_can_retry_document(document_id))
        if can_retry:
            asyncio.run(_increment_document_retry_count(document_id))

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
    _update_child_job_status_sync(child_job_id, 'FAILED')

    if document_id:
        asyncio.run(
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
        can_retry = asyncio.run(_can_retry_document(document_id))
        if can_retry:
            asyncio.run(_increment_document_retry_count(document_id))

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
    _update_child_job_status_sync(child_job_id, 'FAILED')

    if document_id:
        asyncio.run(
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
) -> dict[str, Any] | None:
    """
    Handle ValueError during document embedding.

    Args:
        e: ValueError
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID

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
            original_error=str(e),
        )
        return None  # Signal to raise

    # Empty content error
    if 'empty content' in error_str:
        if document_id:
            asyncio.run(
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
            original_error=str(e),
        )
        return {
            'success': False,
            'document_key': document_key,
            'error': 'Document has no content',
            'permanent_failure': True,
        }

    # Other ValueError - mark as embedding failure
    if document_id:
        asyncio.run(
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
        original_error=str(e),
    )
    return None  # Signal to raise


def _handle_embedding_generic_error(
    e: Exception,
    document_key: str,
    document_id: str | None,
    task_request_id: str,
    child_job_id: str | None,
) -> dict[str, Any] | None:
    """
    Handle generic errors during document embedding.

    Args:
        e: Exception
        document_key: Document key
        document_id: Optional document ID
        task_request_id: Task request ID
        child_job_id: Optional child job ID

    Returns:
        Error response dict if max retries exceeded, None if should retry
    """
    error_str = str(e).lower()

    # Categorize errors and mark document as failed
    if 'weaviate' in error_str or 'vector' in error_str or 'db' in error_str:
        if document_id:
            asyncio.run(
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
            asyncio.run(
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
        asyncio.run(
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
        original_error=str(e),
    )

    # Check retry eligibility
    can_retry = True
    if document_id:
        can_retry = asyncio.run(_can_retry_document(document_id))
        if can_retry:
            asyncio.run(_increment_document_retry_count(document_id))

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

    # Generate idempotency token if not provided
    if not idempotency_token:
        idempotency_token = f'process_doc:{document_key}:{self.request.id}'

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        idempotency_token=idempotency_token,
    )

    # Check if this operation was already completed
    existing_result = asyncio.run(_check_idempotency_token(idempotency_token))
    if existing_result:
        logger.info(
            'document_processing_already_completed',
            document_key=document_key,
            idempotency_token=idempotency_token,
        )
        return existing_result

    # Update child job to IN_PROGRESS (idempotent)
    _update_child_job_status_sync(child_job_id, 'IN_PROGRESS')

    try:
        result = asyncio.run(
            process_document(
                document_key,
                document_url,
                processing_options,
                parent_job_id=parent_job_id,
                document_id=document_id,
                organization_id=organization_id,
                filename=filename,
            )
        )

        # Validate response after async execution
        validate_result(result)

    except httpx.HTTPStatusError as e:
        error_response = _handle_http_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        if error_response:
            return error_response
        raise self.retry(exc=e) from e

    except RuntimeError as e:
        error_response = _handle_runtime_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        if error_response:
            return error_response
        raise self.retry(exc=e) from e

    except CoreAPIError as e:
        error_response = _handle_core_api_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        if error_response:
            return error_response
        raise self.retry(exc=e) from e

    except Exception as e:
        _handle_generic_processing_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        raise

    else:
        _update_child_job_status_sync(child_job_id, 'COMPLETED')

        logger.info(
            'document_processed_successfully',
            document_key=document_key,
            task_id=self.request.id,
        )

        success_response = {
            'success': True,
            'document_key': document_key,
            'document_url': document_url,
            'message': 'Document processed successfully',
            'core_api_response': result,
        }

        # Store result with idempotency token
        asyncio.run(
            _store_idempotency_token(
                idempotency_token,
                success_response,
                operation_type='process_document',
                resource_id=document_id or document_key,
            )
        )

        return success_response


@celery_app.task(
    bind=True,
    name='tasks.embed_document',
    max_retries=3,
    default_retry_delay=60,
)
def embed_document_task(
    self,
    document_id: str,
    document_key: str,
    document_url: str,
    sharepoint_site_id: str,
    embedding_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """
    Embed a document asynchronously.

    This is a shell implementation that logs the request and returns success.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_id: Unique document identifier
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        sharepoint_site_id: SharePoint site ID
        embedding_options: Optional embedding configuration
        parent_job_id: Optional parent ServiceJob ID for tracking
        child_job_id: Optional child ServiceJob ID for status updates
        organization_id: Optional organization ID for job creation
        filename: Optional filename for job description

    Returns:
        Embedding result dictionary
    """
    embedding_options = embedding_options or {}

    logger.info(
        'embedding_document',
        document_id=document_id,
        document_key=document_key,
        document_url=document_url,
        sharepoint_site_id=sharepoint_site_id,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        organization_id=organization_id,
        filename=filename,
    )

    # Update child job to IN_PROGRESS (non-critical, continue on failure)
    _safe_update_job_status(
        child_job_id, 'IN_PROGRESS', context='to_in_progress', log_level='exception'
    )

    try:
        result = asyncio.run(
            embed_document(
                document_id,
                document_key,
                document_url,
                sharepoint_site_id,
                embedding_options,
            )
        )
        embedding_succeeded = result.get('success', False)

        # Handle embedding failure
        if not embedding_succeeded:
            error_msg = result.get('error', 'Unknown error')
            logger.error(
                'document_embedding_failed',
                document_key=document_key,
                error=error_msg,
                task_id=self.request.id,
            )

            # Mark document as failed with embedding error
            if document_id:
                asyncio.run(
                    _mark_document_failed(
                        document_id=document_id,
                        failure_status='FAILED_EMBEDDING',
                        failure_reason='EMBEDDING_ERROR',
                        failure_message='Document embedding failed',
                        failure_details={
                            'error': error_msg,
                            'document_key': document_key,
                        },
                    )
                )

            _safe_update_job_status(
                child_job_id,
                'FAILED',
                context='after_embedding_failure',
                log_level='critical',
                raise_on_error=True,
                embedding_error=error_msg,
            )

            # Check if we can retry
            can_retry = asyncio.run(_can_retry_document(document_id))
            if can_retry:
                asyncio.run(_increment_document_retry_count(document_id))
                exc = Exception(error_msg)
                raise self.retry(exc=exc) from exc  # noqa: TRY301

            logger.exception(
                'embedding_max_retries_exceeded',
                document_key=document_key,
                error=error_msg,
            )
            return {
                'success': False,
                'document_key': document_key,
                'error': 'Max retries exceeded',
                'permanent_failure': True,
            }

    except ValueError as e:
        error_response = _handle_embedding_value_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        if error_response:
            return error_response
        raise

    except Exception as e:
        error_response = _handle_embedding_generic_error(
            e, document_key, document_id, self.request.id, child_job_id
        )
        if error_response:
            return error_response
        raise

    # Embedding succeeded - CRITICAL: Must update job to COMPLETED
    _safe_update_job_status(
        child_job_id,
        'COMPLETED',
        context='after_successful_embedding',
        log_level='critical',
        raise_on_error=True,
        document_id=document_id,
        document_key=document_key,
        embedding_result=result,
    )

    logger.info(
        'document_embedded_and_job_updated_successfully',
        document_id=document_id,
        child_job_id=child_job_id,
        task_id=self.request.id,
    )

    return {
        'success': True,
        'document_key': document_key,
        'document_url': document_url,
        'message': 'Document embedded successfully',
        'core_api_response': result,
    }


@celery_app.task(
    bind=True,
    name='tasks.process_chat',
    max_retries=3,
    default_retry_delay=60,
)
def process_chat_task(
    self,
    chat_id: str,
    user_id: str,
    message: str,
    sharepoint_site_ids: list[str],
    created_at: str,
    external_search_enabled: bool = False,
) -> dict[str, Any]:
    """
    Process a chat message asynchronously.

    This is a shell implementation that logs the request and returns success.

    Args:
        self: Task instance (auto-injected when bind=True)
        chat_id: Unique chat identifier
        user_id: User identifier
        message: Chat message content
        sharepoint_site_ids: List of SharePoint site IDs to search
        created_at: Message creation timestamp (ISO format)
        external_search_enabled: Whether to use external sources to supplement response

    Returns:
        Chat processing result dictionary
    """
    logger.info(
        'processing_chat_task',
        chat_id=chat_id,
        user_id=user_id,
        message=message,
        sharepoint_site_ids=sharepoint_site_ids,
        created_at=created_at,
        external_search_enabled=external_search_enabled,
        task_id=self.request.id,
    )

    try:
        result = asyncio.run(
            process_chat(
                chat_id=chat_id,
                user_id=user_id,
                message=message,
                sharepoint_site_ids=sharepoint_site_ids,
                created_at=created_at,
                external_search_enabled=external_search_enabled,
            )
        )

    except Exception as e:
        logger.exception(
            'chat_processing_error',
            chat_id=chat_id,
            error=str(e),
            task_id=self.request.id,
        )
        raise
    else:
        logger.info(
            'chat_processed_successfully',
            chat_id=chat_id,
            task_id=self.request.id,
        )

        return {
            'success': True,
            'chat_id': chat_id,
            'user_id': user_id,
            'message': 'Chat processed successfully',
            'result': result,
        }
