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
        _update_child_job_status_sync(child_job_id, 'FAILED')

        # Handle HTTP errors - don't retry on 404 (document not found/URL expired)
        if e.response.status_code == HTTPStatus.NOT_FOUND:
            logger.exception(
                'document_not_found_permanent_failure',
                document_key=document_key,
                status_code=e.response.status_code,
                task_id=self.request.id,
                error=str(e),
            )
            # Don't retry - this is a permanent failure
            return {
                'success': False,
                'document_key': document_key,
                'error': 'Document not found or URL expired (404)',
                'permanent_failure': True,
            }
        # Retry on other HTTP errors (5xx, etc.)
        logger.exception(
            'document_download_http_error',
            document_key=document_key,
            status_code=e.response.status_code,
            error=str(e),
            task_id=self.request.id,
        )
        raise self.retry(exc=e) from e

    except CoreAPIError as e:
        _update_child_job_status_sync(child_job_id, 'FAILED')

        logger.exception(
            'document_processing_failed',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        # Retry on API errors
        raise self.retry(exc=e) from e

    except Exception as e:
        _update_child_job_status_sync(child_job_id, 'FAILED')

        logger.exception(
            'document_processing_error',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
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
            _safe_update_job_status(
                child_job_id,
                'FAILED',
                context='after_embedding_failure',
                log_level='critical',
                raise_on_error=True,
                embedding_error=error_msg,
            )
            exc = Exception(error_msg)
            raise self.retry(exc=exc) from exc  # noqa: TRY301

    except Exception as e:
        logger.exception(
            'document_embedding_error',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        _safe_update_job_status(
            child_job_id,
            'FAILED',
            context='after_embedding_error',
            log_level='critical',
            raise_on_error=True,
            original_error=str(e),
        )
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
