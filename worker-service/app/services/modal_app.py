"""
Modal app for GPU-accelerated document processing.

Replaces the Celery GPU worker for document processing tasks.
Embedding and chat tasks remain on Celery (default queue) since they
only call external APIs (VoyageAI, Anthropic) and don't need GPU hardware.

Deploy:
    modal deploy app/services/modal_app.py

Required Modal secret (create via `modal secret create wavv-worker-secrets`):
    - CORE_API_BASE_URL
    - CORE_API_SERVICE_SECRET
    - CELERY_BROKER_URL          (Redis URL, used for distributed locking)
"""

from pathlib import Path

import modal

# ---------------------------------------------------------------------------
# Modal App Configuration
# ---------------------------------------------------------------------------

app = modal.App('wavv-document-processor')

# Shared volume for large PDF batch files (cross-container access)
batch_volume = modal.Volume.from_name('wavv-pdf-batches', create_if_missing=True)

# Project root for mounting local app package into containers
_project_root = Path(__file__).resolve().parent.parent.parent

# Container image with Docling, OCR, and all processing dependencies
docling_image = (
    modal.Image.debian_slim(python_version='3.10')
    .apt_install(
        'qpdf',
        'curl',
        'libreoffice-calc',
        'libreoffice-writer',
        'libreoffice-core',
        'libgl1',
        'libglib2.0-0',
        'libsm6',
        'libxext6',
        'libxrender1',
        'libxcb1',
    )
    .pip_install(
        'docling==2.15.0',
        'tiktoken==0.8.0',
        'httpx==0.26.0',
        'structlog==24.1.0',
        'openpyxl',
        'redis==5.0.1',
        'pydantic==2.7.4',
        'pydantic-settings==2.3.0',
        'python-dotenv==1.0.0',
    )
    # Pre-download Docling + EasyOCR models to avoid cold-start races.
    # This mirrors the Dockerfile's model pre-download step.
    .run_commands(
        'python -c "'
        'from docling.datamodel.pipeline_options import PdfPipelineOptions; '
        'from docling.pipeline.standard_pdf_pipeline import StandardPdfPipeline; '
        'StandardPdfPipeline(pipeline_options=PdfPipelineOptions())'
        '"'
    )
    # Mount local app package so business logic is available in containers
    # (replaces removed modal.Mount API)
    .add_local_dir(
        str(_project_root / 'app'),
        remote_path='/root/app',
    )
)


# ---------------------------------------------------------------------------
# Batch processing function (for large PDFs, replaces Celery chord fan-out)
# ---------------------------------------------------------------------------


@app.function(
    image=docling_image,
    gpu='A10G',
    timeout=600,
    retries=2,
    volumes={'/data': batch_volume},
    secrets=[modal.Secret.from_name('staging')],
)
def process_pdf_batch_modal(
    batch_pdf_path: str,
    batch_index: int,
    start_page: int,
    end_page: int,
) -> dict:
    """Process a single pre-split PDF batch with Docling on GPU.

    Reads the batch file from the shared volume, processes it, and returns
    the Docling output. Called in parallel via starmap() from the main
    orchestrator function.
    """
    import sys

    sys.path.insert(0, '/root')

    import structlog

    from app.services.business_logic.document_processor import process_single_pdf_batch
    from app.services.business_logic.document_utils import cleanup_temp_file

    logger = structlog.get_logger()

    # Reload volume to see batch files written by the orchestrator
    batch_volume.reload()

    logger.info(
        'modal_batch_starting',
        batch_pdf_path=batch_pdf_path,
        batch_index=batch_index,
        start_page=start_page,
        end_page=end_page,
    )

    try:
        batch_output = process_single_pdf_batch(
            batch_pdf_path=batch_pdf_path,
            batch_index=batch_index,
            start_page=start_page,
            end_page=end_page,
        )

    except Exception as e:
        logger.exception(
            'modal_batch_failed',
            batch_index=batch_index,
            error=str(e),
        )
        return {
            'success': False,
            'batch_index': batch_index,
            'error': str(e),
            'error_type': type(e).__name__,
        }

    else:
        logger.info(
            'modal_batch_completed',
            batch_index=batch_index,
            texts=len(batch_output.get('texts', [])),
            tables=len(batch_output.get('tables', [])),
        )

        return {
            'success': True,
            'batch_index': batch_index,
            'batch_output': batch_output,
        }

    finally:
        cleanup_temp_file(batch_pdf_path, 'modal_batch_file')


# ---------------------------------------------------------------------------
# Main document processing function (replaces Celery process_document_task)
# ---------------------------------------------------------------------------


@app.function(
    image=docling_image,
    gpu='A10G',
    timeout=3600,
    retries=2,
    volumes={'/data': batch_volume},
    secrets=[modal.Secret.from_name('staging')],
)
def process_document_modal(  # noqa: PLR0911, PLR0912, PLR0915
    document_key: str,
    document_url: str,
    processing_options: dict | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict:
    """Process a document with Docling on Modal GPU.

    Handles the full lifecycle: idempotency check, distributed locking,
    download, processing (inline for small docs, parallel batches for
    large PDFs via Modal starmap), upload to S3, and error reporting.

    For large PDFs (>PDF_LARGE_THRESHOLD pages), batch files are written
    to the shared volume and processed in parallel via
    process_pdf_batch_modal.starmap().
    """
    import sys

    sys.path.insert(0, '/root')

    import asyncio
    import shutil
    import uuid
    from http import HTTPStatus
    from pathlib import Path
    from urllib.parse import quote

    import httpx
    import redis as redis_lib
    import structlog

    from app.core.config import settings
    from app.core.exceptions import CoreAPIError
    from app.services.business_logic.document_processor import (
        calculate_batch_ranges,
        complete_and_upload_document,
        get_pdf_page_count,
        merge_docling_outputs,
        process_with_docling,
        repair_pdf,
        split_pdf_all_batches,
        validate_result,
    )
    from app.services.business_logic.document_utils import (
        cleanup_temp_file,
        download_document,
    )
    from app.services.core_api_client import CoreAPIClient

    logger = structlog.get_logger()
    processing_options = processing_options or {}
    call_id = str(uuid.uuid4())[:12]

    # -------------------------------------------------------------------
    # Helper functions (duplicated from tasks.py to avoid Celery imports)
    # -------------------------------------------------------------------

    async def _update_job_status(job_id: str, status: str, max_retries: int = 5):
        last_exc = None
        for attempt in range(max_retries):
            try:
                await CoreAPIClient().patch(
                    endpoint=f'/api/v1/jobs/{job_id}/status',
                    data={'status': status},
                )
            except Exception as e:
                last_exc = e
                if attempt < max_retries - 1:
                    await asyncio.sleep(2**attempt)
            else:
                return
        raise last_exc

    def safe_update_job(job_id: str | None, status: str):
        if not job_id:
            return
        try:
            asyncio.run(_update_job_status(job_id, status))
        except Exception as e:
            logger.exception(
                'modal_job_status_update_failed',
                job_id=job_id,
                status=status,
                error=str(e),
            )

    async def _mark_document_failed(
        doc_id, failure_status, failure_reason, failure_message, failure_details=None
    ):
        try:
            await CoreAPIClient().post(
                endpoint=f'/api/v1/documents/{doc_id}/mark-failed',
                data={
                    'failureStatus': failure_status,
                    'failureReason': failure_reason,
                    'failureMessage': failure_message,
                    'failureDetails': failure_details or {},
                },
            )
        except Exception as e:
            logger.exception(
                'modal_mark_failed_error', document_id=doc_id, error=str(e)
            )

    async def _check_idempotency(token: str) -> dict | None:
        try:
            encoded = quote(token, safe='')
            resp = await CoreAPIClient().get(
                endpoint=f'/api/v1/internal/idempotency/{encoded}'
            )
            if resp.get('success') and resp.get('data'):
                return resp['data'].get('result')
        except Exception:
            pass
        return None

    async def _store_idempotency(token: str, result: dict, resource_id: str = ''):
        try:
            await CoreAPIClient().post(
                endpoint='/api/v1/internal/idempotency',
                data={
                    'token': token,
                    'operationType': 'process_document',
                    'resourceId': resource_id,
                    'result': result,
                    'ttlSeconds': 86400,
                },
            )
        except Exception as e:
            logger.exception('modal_store_idempotency_failed', error=str(e))

    def acquire_lock(cjid: str | None, lid: str, ttl: int = 7200) -> bool:
        if not cjid:
            return True
        key = f'processing_lock:{cjid}'
        try:
            r = redis_lib.from_url(settings.CELERY_BROKER_URL)
            if r.set(key, lid, nx=True, ex=ttl):
                return True
            existing = r.get(key)
            if existing and existing.decode() == lid:
                r.expire(key, ttl)
                return True
            logger.info('modal_duplicate_task_skipped', child_job_id=cjid)
        except Exception:
            return True  # Don't block on lock errors
        return False

    def release_lock(cjid: str | None, lid: str):
        if not cjid:
            return
        key = f'processing_lock:{cjid}'
        try:
            r = redis_lib.from_url(settings.CELERY_BROKER_URL)
            existing = r.get(key)
            if existing and existing.decode() == lid:
                r.delete(key)
        except Exception:
            pass

    # -------------------------------------------------------------------
    # Main processing logic
    # -------------------------------------------------------------------

    if not idempotency_token:
        idempotency_token = f'process_doc:{document_key}:{child_job_id or call_id}'

    logger.info(
        'modal_processing_document',
        document_key=document_key,
        document_url=document_url,
        child_job_id=child_job_id,
        modal_call_id=call_id,
    )

    # Distributed lock: prevent duplicate processing from SQS redelivery
    if not acquire_lock(child_job_id, call_id):
        return {
            'success': True,
            'document_key': document_key,
            'message': 'Duplicate task skipped - already being processed',
            'deduplicated': True,
        }

    # Idempotency check
    existing_result = asyncio.run(_check_idempotency(idempotency_token))
    if existing_result:
        logger.info(
            'modal_already_completed',
            document_key=document_key,
            idempotency_token=idempotency_token,
        )
        return existing_result

    # Mark job IN_PROGRESS
    safe_update_job(child_job_id, 'IN_PROGRESS')

    temp_file_path = None
    repaired_pdf_path = None
    local_batch_paths: list[str] = []
    vol_dir: str | None = None

    try:
        # Step 1: Download the document
        temp_file_path = asyncio.run(download_document(document_url, document_key))
        logger.info('modal_document_downloaded', document_key=document_key)

        # Step 2: Check if large PDF → parallel batch processing
        file_ext = Path(temp_file_path).suffix.lower()
        page_count = 0
        if file_ext == '.pdf':
            try:
                page_count = get_pdf_page_count(temp_file_path)
            except Exception:
                page_count = 0

        if page_count > settings.PDF_LARGE_THRESHOLD:
            # -------------------------------------------------------
            # Large PDF: repair → split → Modal starmap → merge → upload
            # -------------------------------------------------------
            logger.info(
                'modal_large_pdf_detected',
                document_key=document_key,
                page_count=page_count,
                batch_size=settings.PDF_BATCH_SIZE,
            )

            # Repair PDF upfront (skip validation — repair implicitly validates)
            repair_timeout = max(120, int(page_count * 0.15))
            repaired_pdf_path = repair_pdf(temp_file_path, timeout=repair_timeout)

            # Calculate batch ranges and pre-split PDF
            split_timeout = max(120, int(page_count * 0.15))
            batch_ranges = calculate_batch_ranges(page_count, settings.PDF_BATCH_SIZE)
            local_batch_paths = split_pdf_all_batches(
                repaired_pdf_path, batch_ranges, timeout=split_timeout
            )

            # Copy batch files to shared volume for cross-container access
            vol_dir = f"/data/{document_key.replace('/', '_')}_{call_id}"
            Path(vol_dir).mkdir(parents=True, exist_ok=True)

            vol_batch_paths: list[str] = []
            for i, path in enumerate(local_batch_paths):
                vol_path = f'{vol_dir}/batch_{i}.pdf'
                shutil.copy2(path, vol_path)
                vol_batch_paths.append(vol_path)

            batch_volume.commit()

            # Parallel processing via Modal starmap
            # (replaces Celery chord + group pattern)
            batch_args = [
                (vol_path, idx, start, end)
                for idx, (vol_path, (start, end)) in enumerate(
                    zip(vol_batch_paths, batch_ranges, strict=False)
                )
            ]

            logger.info(
                'modal_dispatching_batch_processing',
                num_batches=len(batch_args),
                document_key=document_key,
            )

            batch_results = list(process_pdf_batch_modal.starmap(batch_args))

            # Check batch results
            all_succeeded = all(r.get('success', False) for r in batch_results)

            if not all_succeeded:
                failed = [r for r in batch_results if not r.get('success')]
                logger.error(
                    'modal_batch_failures',
                    document_key=document_key,
                    failed_count=len(failed),
                    total_count=len(batch_results),
                    errors=[r.get('error', 'unknown') for r in failed],
                )

                if document_id:
                    asyncio.run(
                        _mark_document_failed(
                            document_id,
                            'FAILED_PROCESSING',
                            'BATCH_PROCESSING_PARTIAL_FAILURE',
                            f'{len(failed)}/{len(batch_results)} batches failed',
                            {'failed_batches': failed},
                        )
                    )

                safe_update_job(child_job_id, 'FAILED')
                return {
                    'success': False,
                    'document_key': document_key,
                    'message': f'{len(failed)}/{len(batch_results)} batches failed',
                    'failed_batches': failed,
                }

            # Merge batch outputs with correct page numbers
            batch_outputs = [r['batch_output'] for r in batch_results]
            merged = merge_docling_outputs(batch_outputs, batch_ranges)

            logger.info(
                'modal_batch_outputs_merged',
                document_key=document_key,
                total_texts=len(merged.get('texts', [])),
                total_tables=len(merged.get('tables', [])),
            )

            # Upload merged result to S3
            result = asyncio.run(
                complete_and_upload_document(
                    document_key=document_key,
                    docling_result=merged,
                    parent_job_id=parent_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                )
            )
            validate_result(result)

        else:
            # -------------------------------------------------------
            # Small document: process inline with Docling
            # -------------------------------------------------------
            docling_result = process_with_docling(temp_file_path)

            result = asyncio.run(
                complete_and_upload_document(
                    document_key=document_key,
                    docling_result=docling_result,
                    parent_job_id=parent_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                )
            )
            validate_result(result)

    except httpx.HTTPStatusError as e:
        safe_update_job(child_job_id, 'FAILED')
        release_lock(child_job_id, call_id)

        if e.response.status_code == HTTPStatus.NOT_FOUND:
            if document_id:
                asyncio.run(
                    _mark_document_failed(
                        document_id,
                        'FAILED_UNSUPPORTED',
                        'DOCUMENT_NOT_FOUND',
                        'Document not found or URL expired (404)',
                        {'status_code': 404, 'document_key': document_key},
                    )
                )
            return {
                'success': False,
                'document_key': document_key,
                'error': 'Document not found or URL expired (404)',
                'permanent_failure': True,
            }

        if document_id:
            asyncio.run(
                _mark_document_failed(
                    document_id,
                    'FAILED_PROCESSING',
                    'HTTP_ERROR',
                    f'HTTP error {e.response.status_code} during download',
                    {
                        'status_code': e.response.status_code,
                        'document_key': document_key,
                    },
                )
            )
        raise  # Let Modal handle retry

    except RuntimeError as e:
        safe_update_job(child_job_id, 'FAILED')
        release_lock(child_job_id, call_id)
        error_str = str(e).lower()

        # PDF corruption — permanent failure
        if 'pdf' in error_str and (
            'corrupt' in error_str
            or 'invalid' in error_str
            or 'validation failed' in error_str
        ):
            if document_id:
                asyncio.run(
                    _mark_document_failed(
                        document_id,
                        'FAILED_CORRUPTED',
                        'PDF_CORRUPTED',
                        'PDF file is corrupted and could not be repaired',
                        {'error': str(e), 'document_key': document_key},
                    )
                )
            return {
                'success': False,
                'document_key': document_key,
                'error': 'PDF file is corrupted',
                'permanent_failure': True,
            }

        # Unsupported format — permanent failure
        if 'unsupported' in error_str or 'not supported' in error_str:
            if document_id:
                asyncio.run(
                    _mark_document_failed(
                        document_id,
                        'FAILED_UNSUPPORTED',
                        'UNSUPPORTED_FORMAT',
                        'File format is not supported',
                        {'error': str(e), 'document_key': document_key},
                    )
                )
            return {
                'success': False,
                'document_key': document_key,
                'error': 'Unsupported file format',
                'permanent_failure': True,
            }

        # Generic processing error — let Modal retry
        if document_id:
            asyncio.run(
                _mark_document_failed(
                    document_id,
                    'FAILED_PROCESSING',
                    'PROCESSING_ERROR',
                    'Document processing failed',
                    {'error': str(e), 'document_key': document_key},
                )
            )
        raise

    except CoreAPIError as e:
        safe_update_job(child_job_id, 'FAILED')
        release_lock(child_job_id, call_id)

        if document_id:
            asyncio.run(
                _mark_document_failed(
                    document_id,
                    'FAILED_PROCESSING',
                    'CORE_API_ERROR',
                    'Core API error during processing',
                    {'error': str(e), 'document_key': document_key},
                )
            )
        raise  # Let Modal retry

    except Exception as e:
        safe_update_job(child_job_id, 'FAILED')
        release_lock(child_job_id, call_id)

        if document_id:
            asyncio.run(
                _mark_document_failed(
                    document_id,
                    'FAILED_PROCESSING',
                    'UNKNOWN_ERROR',
                    'Unexpected error during document processing',
                    {
                        'error': str(e),
                        'error_type': type(e).__name__,
                        'document_key': document_key,
                    },
                )
            )
        raise

    else:
        # Success
        safe_update_job(child_job_id, 'COMPLETED')

        success_response = {
            'success': True,
            'document_key': document_key,
            'document_url': document_url,
            'message': 'Document processed successfully via Modal',
            'core_api_response': result,
        }

        asyncio.run(
            _store_idempotency(
                idempotency_token,
                success_response,
                resource_id=document_id or document_key,
            )
        )

        logger.info(
            'modal_document_processed_successfully',
            document_key=document_key,
            modal_call_id=call_id,
        )

        return success_response

    finally:
        # Clean up all temporary files
        cleanup_temp_file(temp_file_path, 'modal_temp_document')
        cleanup_temp_file(repaired_pdf_path, 'modal_repaired_pdf')
        for path in local_batch_paths:
            cleanup_temp_file(path, 'modal_local_batch')

        # Clean up volume directory
        if vol_dir:
            try:
                shutil.rmtree(vol_dir, ignore_errors=True)
                batch_volume.commit()
            except Exception:
                pass
