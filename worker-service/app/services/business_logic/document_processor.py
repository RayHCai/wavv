import json
from pathlib import Path
from typing import Any

import httpx
import structlog
from docling.document_converter import DocumentConverter

from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_utils import download_document
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


def validate_result(result: dict[str, Any]) -> None:
    """Validate core API response and raise if unsuccessful."""
    if not result.get('success', False):
        raise CoreAPIError(
            message='Core API processing failed',
            response=result,
            status_code=result.get('status_code'),
        )


def process_with_docling(file_path: str) -> dict[str, Any]:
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


async def upload_json_to_s3(s3_url: str, content: dict[str, Any]) -> None:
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


async def process_document(
    document_key: str,
    document_url: str,
    processing_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Process document: download, transform with Docling, upload to S3, and notify completion.

    Args:
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        processing_options: Optional processing configuration

    Returns:
        Processing result dictionary with success status and S3 URL
    """
    processing_options = processing_options or {}

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
    )

    # Download file from S3
    temp_file_path = await download_document(document_url, document_key)

    try:
        logger.info(
            'document_downloaded',
            document_key=document_key,
        )

        # Process document with Docling
        docling_result = process_with_docling(temp_file_path)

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

        response_data = response.get('data', {})

        # Check if document was already completed by another worker
        if response_data.get('alreadyCompleted', False):
            logger.info(
                'document_already_completed_skipping_upload',
                document_key=document_key,
                ocr_s3_key=response_data.get('ocrS3Key'),
            )
            return {
                'success': True,
                'already_completed': True,
                'ocr_s3_key': response_data.get('ocrS3Key'),
            }

        # Get signed S3 URL from response
        s3_url = response_data.get('s3Url')
        if not s3_url:
            msg = 'No s3Url provided in core API response'
            raise ValueError(msg)

        # Upload Docling result to S3 using signed URL
        await upload_json_to_s3(s3_url, docling_result)

        return {'success': True, 's3_url': s3_url}
    finally:
        # Clean up temporary file
        if Path(temp_file_path).exists():
            Path(temp_file_path).unlink()
            logger.info('temp_file_cleaned_up', file_path=temp_file_path)
