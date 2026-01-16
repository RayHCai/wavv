import asyncio
from typing import Any

import structlog

from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_embedder import embed_document
from app.services.business_logic.document_processor import (
    process_document,
    validate_result,
)
from app.services.celery_app import celery_app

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

        # TODO: Send a request to core api in the /archive route

        logger.info(
            'document_embedded_successfully',
            document_key=document_key,
            task_id=self.request.id,
        )

    except Exception as e:
        logger.exception(
            'document_embedding_error',
            document_key=document_key,
            error=str(e),
            task_id=self.request.id,
        )
        raise
    else:
        return result
