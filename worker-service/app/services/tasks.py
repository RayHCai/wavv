import asyncio
from http import HTTPStatus
from typing import Any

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
) -> dict[str, Any]:
    """
    Process a document asynchronously with Docling.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        processing_options: Optional processing configuration

    Returns:
        Processing result dictionary
    """
    processing_options = processing_options or {}

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
        task_id=self.request.id,
    )

    try:
        result = asyncio.run(
            process_document(document_key, document_url, processing_options)
        )

        # Validate response after async execution
        validate_result(result)

    except httpx.HTTPStatusError as e:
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
        logger.exception(
            'document_processing_failed',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        # Retry on API errors
        raise self.retry(exc=e) from e

    except Exception as e:
        logger.exception(
            'document_processing_error',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        raise

    else:
        logger.info(
            'document_processed_successfully',
            document_key=document_key,
            task_id=self.request.id,
        )

        return {
            'success': True,
            'document_key': document_key,
            'document_url': document_url,
            'message': 'Document processed successfully',
            'core_api_response': result,
        }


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
) -> dict[str, Any]:
    """
    Embed a document asynchronously.

    This is a shell implementation that logs the request and returns success.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_id: Unique document identifier
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        embedding_options: Optional embedding configuration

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

        async def archive_document():
            core_api_client = CoreAPIClient()

            return await core_api_client.post(
                endpoint='/api/v1/documents/archive', data={'ocrS3Key': document_key}
            )

        archive_response = asyncio.run(archive_document())

    except Exception as e:
        logger.exception(
            'document_embedding_error',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        raise
    else:
        # Handle embedding failure
        if not result.get('success', False):
            error_msg = result.get('error', 'Unknown error')
            logger.error(
                'document_embedding_failed',
                document_key=document_key,
                error=error_msg,
                task_id=self.request.id,
            )
            exc = Exception(error_msg)
            raise self.retry(exc=exc) from exc

        # Handle archive failure
        if not archive_response.get('success', False):
            error_msg = archive_response.get('error', 'Unknown archiving error')
            logger.error(
                'document_archiving_failed',
                document_key=document_key,
                error=error_msg,
                task_id=self.request.id,
            )
            exc = Exception(error_msg)
            raise self.retry(exc=exc) from exc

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
