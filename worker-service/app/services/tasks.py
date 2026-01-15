import asyncio
import json
import os
import tempfile
from pathlib import Path
from typing import Any

import httpx
import structlog
from docling.document_converter import DocumentConverter

from app.core.exceptions import CoreAPIError
from app.services.celery_app import celery_app
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


def _validate_result(result: dict[str, Any]) -> None:
    """Validate core API response and raise if unsuccessful."""
    if not result.get('success', False):
        raise CoreAPIError(
            message='Core API processing failed',
            response=result,
            status_code=result.get('status_code'),
        )


async def _download_document(document_url: str, document_key: str) -> str:
    """Download document from URL and save to temporary file.

    Args:
        document_url: URL to download document from
        document_key: Document identifier used to extract filename

    Returns:
        Path to temporary file
    """
    logger.info('downloading_document', document_url=document_url)

    async with httpx.AsyncClient() as client:
        response = await client.get(document_url, timeout=300.0)
        response.raise_for_status()

        # Save to temporary file
        # Extract just the filename from document_key to avoid path issues
        filename = Path(document_key).name

        # Create a unique temp file with the original extension
        ext = Path(filename).suffix
        temp_fd, temp_file_path = tempfile.mkstemp(suffix=ext, prefix='doc_')

        try:
            with os.fdopen(temp_fd, 'wb') as f:
                f.write(response.content)
        except Exception:
            # Clean up temp file if write fails
            if Path(temp_file_path).exists():
                Path(temp_file_path).unlink()
            raise
        else:
            logger.info('document_downloaded', file_path=temp_file_path)
            return temp_file_path


def _process_with_docling(file_path: str) -> dict[str, Any]:
    """Process document with Docling to extract text, tables, and layout.

    Args:
        file_path: Path to document file

    Returns:
        Dictionary containing Docling transformation results
    """
    logger.info('processing_with_docling', file_path=file_path)

    converter = DocumentConverter()
    result = converter.convert(file_path)

    # Convert Docling result to JSON-serializable format
    docling_output = result.document.export_to_dict()

    logger.info(
        'docling_processing_complete', num_pages=len(docling_output.get('pages', []))
    )

    return docling_output


async def _upload_json_to_s3(s3_url: str, content: dict[str, Any]) -> None:
    """Upload JSON content to S3 using pre-signed URL.

    Args:
        s3_url: Pre-signed S3 URL
        content: JSON content to upload
    """
    logger.info('uploading_docling_result_to_s3', s3_url=s3_url)

    async with httpx.AsyncClient() as upload_client:
        upload_response = await upload_client.put(
            s3_url,
            content=json.dumps(content, indent=2).encode('utf-8'),
            headers={
                'Content-Type': 'application/json',
            },
            timeout=300.0,
        )
        upload_response.raise_for_status()

    logger.info(
        'docling_result_uploaded_successfully',
        status_code=upload_response.status_code,
    )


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
        tenant_id: Tenant identifier for S3 path
        document_id: Document ID for S3 path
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

    async def _process():
        """Process document: download, transform with Docling, upload to S3, and notify completion."""
        # Download file from S3
        temp_file_path = await _download_document(document_url, document_key)

        try:
            logger.info(
                'document_downloaded',
                document_key=document_key,
            )

            # Process document with Docling
            docling_result = _process_with_docling(temp_file_path)

            # Notify core API that processing is complete and get signed S3 URL
            core_api_client = CoreAPIClient()
            response = await core_api_client.post(
                endpoint='/api/v1/documents/complete',
                data={'key': document_key},
            )

            if not response.get('success', False):
                raise CoreAPIError(
                    message='Document processing notification failed',
                    response=response,
                )

            # Get signed S3 URL from response
            s3_url = response.get('data', {}).get('s3Url')
            if not s3_url:
                msg = 'No s3Url provided in core API response'
                raise ValueError(msg)

            # Upload Docling result to S3 using signed URL
            await _upload_json_to_s3(s3_url, docling_result)

            return {'success': True, 's3_url': s3_url}
        finally:
            # Clean up temporary file
            if Path(temp_file_path).exists():
                Path(temp_file_path).unlink()
                logger.info('temp_file_cleaned_up', file_path=temp_file_path)

    try:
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
    embedding_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Embed a document asynchronously.

    This is a shell implementation that logs the request and returns success.

    Args:
        self: Task instance (auto-injected when bind=True)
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
        task_id=self.request.id,
    )

    try:
        # TODO: Implement document embedding logic here
        # This is a shell implementation
        logger.info(
            'document_embedding_placeholder',
            document_key=document_key,
            task_id=self.request.id,
            message='Shell task - no actual embedding performed',
        )

        result = {
            'success': True,
            'document_key': document_key,
            'document_url': document_url,
            'message': 'Document embedding task completed (shell implementation)',
        }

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
