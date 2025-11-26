import asyncio
import json
import os
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional

import httpx
import structlog

from app.core.exceptions import CoreAPIError
from app.services.celery_app import celery_app
from app.services.core_api_client import CoreAPIClient
from app.services.ocr.ocr_service import process_document
from app.services.ocr.standardize import standardize_ocr_tax_document_to_json

logger = structlog.get_logger()


def _validate_result(result: Dict[str, Any]) -> None:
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


async def _upload_to_s3(s3_url: str, content: str) -> None:
    """Upload content to S3 using pre-signed URL.

    Args:
        s3_url: Pre-signed S3 URL
        content: Text content to upload
    """
    logger.info('uploading_processed_text_to_s3', s3_url=s3_url)

    async with httpx.AsyncClient() as upload_client:
        upload_response = await upload_client.put(
            s3_url,
            content=content.encode('utf-8'),
            headers={
                'Content-Type': 'text/plain',
            },
            timeout=300.0,
        )
        upload_response.raise_for_status()

    logger.info(
        'processed_text_uploaded_successfully',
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

    async def _process():
        """Process document: download, OCR, upload results."""
        # Download file from S3
        temp_file_path = await _download_document(document_url, document_key)

        # Process document
        # TODO: figure out what to do with processing_options
        try:
            page_data = process_document(temp_file_path)

            logger.info(
                'document_ocr_completed',
                document_key=document_key,
                pages=len(page_data),
            )

            # TODO: Should we do this after everything is complete? -> Will need S3 link, etc
            # Notify core API that processing is complete
            core_api_client = CoreAPIClient()
            response = await core_api_client.post(
                endpoint='/api/v1/documents/complete',
                data={'key': document_key},
            )

            if not response.get('success', False):
                raise CoreAPIError(
                    message='Uploading OCR extracted text failed',
                    response=response,
                )

            # Combine text from all pages
            processed_text = '\n\n'.join(
                f"--- Page {page['page_num']} ---\n{page['text']}" for page in page_data
            )
            s3_url = response.get('data').get('s3Url')

            # Upload processed text to S3
            await _upload_to_s3(s3_url, processed_text)

            # Standardize to JSON with LLM
            json_result = standardize_ocr_tax_document_to_json(processed_text)

            response = await core_api_client.post(
                endpoint='/api/v1/documents/set-extracted',
                data={'key': document_key, 'extractedText': json.dumps(json_result)},
            )

            if not response.get('success', False):
                raise CoreAPIError(
                    message='Uploading formatted extracted JSON failed',
                    response=response,
                )

            # 3. Embed
            # 4. Add to vector DB

            return {'success': True}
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
