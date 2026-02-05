import json
from pathlib import Path
from typing import Any

import httpx
import pandas as pd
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


def convert_xls_to_xlsx(xls_path: str) -> str:
    """Convert legacy .xls file to modern .xlsx format.

    Args:
        xls_path: Path to the .xls file

    Returns:
        Path to the converted .xlsx file
    """
    logger.info('converting_xls_to_xlsx', xls_path=xls_path)

    # Read all sheets from the .xls file
    excel_data = pd.read_excel(xls_path, sheet_name=None, engine='xlrd')

    # Create .xlsx path
    xlsx_path = str(Path(xls_path).with_suffix('.xlsx'))

    # Write to .xlsx format
    with pd.ExcelWriter(xlsx_path, engine='openpyxl') as writer:
        for sheet_name, data in excel_data.items():
            data.to_excel(writer, sheet_name=sheet_name, index=False)

    logger.info('xls_conversion_complete', xlsx_path=xlsx_path)
    return xlsx_path


def process_with_docling(file_path: str) -> dict[str, Any]:
    """Process document with Docling to extract text, tables, and layout.

    Args:
        file_path: Path to document file

    Returns:
        Dictionary containing Docling transformation results
    """
    logger.info('processing_with_docling', file_path=file_path)

    # Check if file is legacy .xls format and convert to .xlsx
    file_path_obj = Path(file_path)
    converted_file_path = None

    if file_path_obj.suffix.lower() == '.xls':
        logger.info('detected_xls_file_converting', file_path=file_path)
        converted_file_path = convert_xls_to_xlsx(file_path)
        processing_path = converted_file_path
    else:
        processing_path = file_path

    try:
        converter = DocumentConverter()
        result = converter.convert(processing_path)

        # Convert Docling result to JSON-serializable format
        docling_output = result.document.export_to_dict()

        logger.info(
            'docling_processing_complete',
            num_pages=len(docling_output.get('pages', [])),
        )

        return docling_output
    finally:
        # Clean up converted file if one was created
        if converted_file_path and Path(converted_file_path).exists():
            Path(converted_file_path).unlink()
            logger.info('converted_file_cleaned_up', file_path=converted_file_path)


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


async def _create_upload_child_job(
    parent_job_id: str,
    _document_key: str,
    filename: str,
    organization_id: str,
    document_id: str,
) -> str | None:
    """Create a child job for upload operation.

    Args:
        parent_job_id: Parent ServiceJob ID
        document_key: Document S3 key
        filename: Document filename for description
        organization_id: Organization ID
        document_id: Document ID

    Returns:
        Upload child job ID or None if creation fails
    """
    try:
        core_api_client = CoreAPIClient()
        response = await core_api_client.post(
            endpoint='/api/v1/jobs',
            data={
                'taskName': f'Upload Processed Document: {filename}',
                'description': f'Uploading processed document {filename} to S3',
                'triggeredBy': 'worker-service',
                'organizationId': organization_id,
                'documentId': document_id,
                'parentTaskId': parent_job_id,
            },
        )

        if not response.get('success'):
            logger.error('failed_to_create_upload_job', parent_job_id=parent_job_id)
            return None

        upload_job_id = response.get('data', {}).get('id')
        logger.info(
            'upload_child_job_created',
            upload_job_id=upload_job_id,
            parent_job_id=parent_job_id,
        )
    except Exception as e:
        logger.exception('error_creating_upload_child_job', error=str(e))
        return None
    else:
        return upload_job_id


async def _update_job_status(job_id: str, status: str) -> None:
    """Update job status in Core API.

    Args:
        job_id: ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
    """
    try:
        core_api_client = CoreAPIClient()
        await core_api_client.patch(
            endpoint=f'/api/v1/jobs/{job_id}/status',
            data={'status': status},
        )
        logger.info('job_status_updated', job_id=job_id, status=status)
    except Exception as e:
        logger.exception(
            'failed_to_update_job_status', job_id=job_id, status=status, error=str(e)
        )


async def process_document(
    document_key: str,
    document_url: str,
    processing_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """Process document: download, transform with Docling, upload to S3, and notify completion.

    Args:
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        processing_options: Optional processing configuration
        parent_job_id: Optional parent ServiceJob ID for tracking
        document_id: Optional document ID for job creation
        organization_id: Optional organization ID for job creation
        filename: Optional filename for job description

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

        # Create upload child job if parent job ID provided
        upload_job_id = None
        if parent_job_id and document_id and organization_id:
            upload_job_id = await _create_upload_child_job(
                parent_job_id=parent_job_id,
                _document_key=document_key,
                filename=filename or document_key,
                organization_id=organization_id,
                document_id=document_id,
            )

            # Update upload job to IN_PROGRESS
            if upload_job_id:
                await _update_job_status(upload_job_id, 'IN_PROGRESS')

        # Upload Docling result to S3 using signed URL
        try:
            await upload_json_to_s3(s3_url, docling_result)

            # Update upload job to COMPLETED
            if upload_job_id:
                await _update_job_status(upload_job_id, 'COMPLETED')

        except Exception:
            # Update upload job to FAILED
            if upload_job_id:
                await _update_job_status(upload_job_id, 'FAILED')
            raise

        return {'success': True, 's3_url': s3_url}
    finally:
        # Clean up temporary file
        if Path(temp_file_path).exists():
            Path(temp_file_path).unlink()
            logger.info('temp_file_cleaned_up', file_path=temp_file_path)
