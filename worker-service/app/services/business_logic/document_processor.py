import json
import subprocess
from pathlib import Path
from typing import Any

import httpx
import structlog
from docling.document_converter import DocumentConverter

from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_utils import download_document
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


def sanitize_json_nulls(obj: Any) -> Any:
    """Recursively replace None/null values with appropriate defaults.

    This prevents JSON serialization errors when Docling outputs contain null
    values in fields that should be strings.

    Args:
        obj: Object to sanitize (dict, list, or primitive)

    Returns:
        Sanitized object with None values replaced with empty strings
    """
    if isinstance(obj, dict):
        return {k: sanitize_json_nulls(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize_json_nulls(item) for item in obj]
    if obj is None:
        return ''  # Replace None with empty string
    return obj


def validate_result(result: dict[str, Any]) -> None:
    """Validate core API response and raise if unsuccessful."""
    if not result.get('success', False):
        raise CoreAPIError(
            message='Core API processing failed',
            response=result,
            status_code=result.get('status_code'),
        )


def validate_pdf(file_path: str) -> tuple[bool, str]:
    """Validate PDF structure using qpdf --check.

    This checks if the PDF is structurally sound and can be parsed.
    Helps identify corrupted PDFs before processing.

    Args:
        file_path: Path to the PDF file to validate

    Returns:
        Tuple of (is_valid, error_message)
        - is_valid: True if PDF passes validation, False otherwise
        - error_message: Empty string if valid, error details if invalid
    """
    logger.info('validating_pdf_structure', file_path=file_path)

    try:
        result = subprocess.run(
            ['qpdf', '--check', file_path],
            capture_output=True,
            text=True,
            timeout=60,  # 1 minute timeout
            check=True,
        )
    except subprocess.TimeoutExpired:
        error_msg = f'PDF validation timed out after 60 seconds for {file_path}'
        logger.warning('pdf_validation_timeout', file_path=file_path)
        return False, error_msg

    except subprocess.CalledProcessError as e:
        error_msg = f'PDF validation failed: {e.stderr}'
        logger.warning(
            'pdf_validation_failed',
            file_path=file_path,
            returncode=e.returncode,
            stdout=e.stdout,
            stderr=e.stderr,
        )
        return False, error_msg

    except Exception as e:
        error_msg = f'Unexpected error during PDF validation: {e}'
        logger.warning('unexpected_error_during_pdf_validation', file_path=file_path)
        return False, error_msg
    else:
        logger.info(
            'pdf_validation_passed',
            file_path=file_path,
            stdout=result.stdout,
        )
        return True, ''


def repair_pdf(file_path: str) -> str:
    """Repair PDF to fix null metadata and structure issues using qpdf.

    Uses qpdf to normalize the PDF structure, which fixes issues like:
    - Null values in PDF objects (forms, annotations, fonts, etc.)
    - Corrupted or malformed PDF structures
    - Missing or invalid object references

    This is more comprehensive than just fixing metadata and addresses
    the root cause of "type must be string, but is null" errors.

    Args:
        file_path: Path to the PDF file to repair

    Returns:
        Path to the repaired PDF file

    Raises:
        RuntimeError: If PDF repair fails
    """
    logger.info('repairing_pdf_with_qpdf', file_path=file_path)

    file_path_obj = Path(file_path)
    repaired_path = str(file_path_obj.with_stem(f'{file_path_obj.stem}_repaired'))

    try:
        # Use qpdf to normalize the PDF structure
        # --linearize: Optimize for web viewing and fix structure
        # This normalizes the entire PDF, fixing null values throughout
        result = subprocess.run(
            [
                'qpdf',
                '--linearize',
                file_path,
                repaired_path,
            ],
            capture_output=True,
            text=True,
            timeout=120,  # 2 minute timeout
            check=True,
        )

        logger.info(
            'qpdf_repair_complete',
            repaired_path=repaired_path,
            stdout=result.stdout,
        )

    except subprocess.TimeoutExpired as e:
        logger.exception('qpdf_repair_timeout', file_path=file_path, timeout=120)
        msg = f'qpdf repair timed out after 120 seconds for {file_path}'
        raise RuntimeError(msg) from e

    except subprocess.CalledProcessError as e:
        logger.exception(
            'qpdf_repair_failed',
            file_path=file_path,
            returncode=e.returncode,
            stdout=e.stdout,
            stderr=e.stderr,
        )
        msg = f'qpdf repair failed: {e.stderr}'
        raise RuntimeError(msg) from e

    except Exception as e:
        logger.exception('unexpected_error_during_pdf_repair', file_path=file_path)
        msg = f'PDF repair failed: {e}'
        raise RuntimeError(msg) from e

    # Verify the output file was created
    if not Path(repaired_path).exists():
        msg = f'Repair succeeded but output file not found: {repaired_path}'
        raise RuntimeError(msg)

    logger.info('pdf_repaired_successfully', repaired_path=repaired_path)
    return repaired_path


def convert_xls_to_xlsx(xls_path: str) -> str:
    """Convert legacy .xls file to modern .xlsx format using LibreOffice.

    Uses LibreOffice in headless mode to convert .xls to .xlsx format.
    This is more robust than xlrd for large and complex Excel files.

    Args:
        xls_path: Path to the .xls file

    Returns:
        Path to the converted .xlsx file

    Raises:
        RuntimeError: If LibreOffice conversion fails
    """
    logger.info('converting_xls_to_xlsx', xls_path=xls_path)

    xls_path_obj = Path(xls_path)
    output_dir = xls_path_obj.parent
    xlsx_path = str(xls_path_obj.with_suffix('.xlsx'))

    try:
        # Use LibreOffice in headless mode to convert the file
        # --headless: Run without GUI
        # --convert-to xlsx: Convert to .xlsx format
        # --outdir: Specify output directory
        result = subprocess.run(
            [
                'soffice',
                '--headless',
                '--convert-to',
                'xlsx',
                '--outdir',
                str(output_dir),
                xls_path,
            ],
            capture_output=True,
            text=True,
            timeout=300,  # 5 minute timeout for large files
            check=True,
        )

        logger.info(
            'libreoffice_conversion_complete',
            xlsx_path=xlsx_path,
            stdout=result.stdout,
        )

    except subprocess.TimeoutExpired as e:
        logger.exception(
            'libreoffice_conversion_timeout', xls_path=xls_path, timeout=300
        )
        msg = f'LibreOffice conversion timed out after 300 seconds for {xls_path}'
        raise RuntimeError(msg) from e

    except subprocess.CalledProcessError as e:
        logger.exception(
            'libreoffice_conversion_failed',
            xls_path=xls_path,
            returncode=e.returncode,
            stdout=e.stdout,
            stderr=e.stderr,
        )
        msg = f'LibreOffice conversion failed: {e.stderr}'
        raise RuntimeError(msg) from e

    except Exception:
        logger.exception('unexpected_error_during_conversion', xls_path=xls_path)
        raise

    # Verify the output file was created
    if not Path(xlsx_path).exists():
        msg = f'Conversion succeeded but output file not found: {xlsx_path}'
        raise RuntimeError(msg)

    return xlsx_path


def _validate_and_repair_pdf(processing_path: str) -> str:
    """Validate and repair PDF if needed.

    Args:
        processing_path: Path to the PDF file to validate

    Returns:
        Path to the validated/repaired PDF (may be same as input or repaired version)

    Raises:
        RuntimeError: If PDF cannot be validated or repaired
    """
    is_valid, validation_error = validate_pdf(processing_path)

    if not is_valid:
        logger.warning(
            'pdf_validation_failed_attempting_repair',
            file_path=processing_path,
            validation_error=validation_error,
        )

        # Attempt to repair the PDF
        repaired_pdf_path = repair_pdf(processing_path)

        # Validate repaired PDF
        is_valid_after_repair, repair_validation_error = validate_pdf(repaired_pdf_path)

        if not is_valid_after_repair:
            logger.error(
                'pdf_still_invalid_after_repair',
                file_path=repaired_pdf_path,
                validation_error=repair_validation_error,
            )
            msg = f'PDF validation failed after repair: {repair_validation_error}'
            raise RuntimeError(msg)

        # Use repaired PDF for processing
        logger.info('pdf_repaired_and_validated', file_path=repaired_pdf_path)
        return repaired_pdf_path

    return processing_path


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
    repaired_pdf_path = None

    if file_path_obj.suffix.lower() == '.xls':
        logger.info('detected_xls_file_converting', file_path=file_path)
        converted_file_path = convert_xls_to_xlsx(file_path)
        processing_path = converted_file_path
    else:
        processing_path = file_path

    try:
        # Validate PDF structure before processing
        if file_path_obj.suffix.lower() == '.pdf':
            validated_path = _validate_and_repair_pdf(processing_path)
            if validated_path != processing_path:
                repaired_pdf_path = validated_path
                processing_path = validated_path

        converter = DocumentConverter()

        # Attempt initial conversion
        try:
            result = converter.convert(processing_path)
        except RuntimeError as e:
            # Handle Docling JSON parsing errors (null values in PDF structure)
            if (
                'json.exception.type_error' in str(e)
                and file_path_obj.suffix.lower() == '.pdf'
                and not repaired_pdf_path  # Only repair if we haven't already
            ):
                logger.warning(
                    'docling_json_error_attempting_pdf_repair',
                    file_path=processing_path,
                    error=str(e),
                )

                # Repair PDF and retry
                repaired_pdf_path = repair_pdf(processing_path)
                result = converter.convert(repaired_pdf_path)
                logger.info('pdf_processed_successfully_after_repair')
            else:
                # Re-raise if not a JSON type error or not a PDF
                raise

        # Convert Docling result to JSON-serializable format
        docling_output = result.document.export_to_dict()

        # Sanitize null values to prevent JSON serialization errors
        docling_output = sanitize_json_nulls(docling_output)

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

        # Clean up repaired PDF if one was created
        if repaired_pdf_path and Path(repaired_pdf_path).exists():
            Path(repaired_pdf_path).unlink()
            logger.info('repaired_pdf_cleaned_up', file_path=repaired_pdf_path)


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
