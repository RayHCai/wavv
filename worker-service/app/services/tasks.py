from typing import Any, Dict, Optional

import structlog

from app.core.exceptions import CoreAPIError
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
    processing_options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Process a document asynchronously.

    Args:
        self: Task instance (auto-injected when bind=True)
        document_key: Unique document identifier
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

    def _validate_result(result: Dict[str, Any]) -> None:
        """Validate core API response and raise if unsuccessful."""
        if not result.get('success', False):
            raise CoreAPIError(
                message='Core API processing failed',
                response=result,
                status_code=result.get('status_code'),
            )

    try:
        # Initialize API clients
        core_api_client = CoreAPIClient()

        # Inform core API that document processing started
        # Using sync version - Celery workers handle async via eventlet/gevent if needed
        import asyncio

        async def _process():
            # 1. Download file from S3
            # 2. Perform processing (e.g., OCR, analysis) based on processing_options
            # 3. Embed
            # 4. Add to vector DB
            # 5. Notify core API of completion

            return await core_api_client.post(
                endpoint='/api/v1/documents/complete',
                data={
                    'key': document_key,
                },
            )

        result = asyncio.run(_process())

        # Validate response after async execution
        _validate_result(result)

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
