"""Document processing Celery tasks (OCR / Docling)."""

from pathlib import Path
from typing import Any

import httpx
import structlog
from celery import chord, group

from app.core.config import settings
from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_processor import (
    calculate_batch_ranges,
    complete_and_upload_document,
    get_pdf_page_count,
    merge_docling_outputs,
    process_single_pdf_batch,
    process_with_docling,
    repair_pdf,
    split_pdf_all_batches,
    validate_result,
)
from app.services.business_logic.document_utils import cleanup_temp_file
from app.services.celery_app import celery_app
from app.services.langfuse_client import document_trace
from app.services.langfuse_client import flush as langfuse_flush
from app.services.tasks._errors import _handle_task_error
from app.services.tasks._helpers import (
    _acquire_processing_lock,
    _check_idempotency_token,
    _handle_callback_failure,
    _handle_callback_success,
    _heartbeat_job,
    _release_processing_lock,
    _safe_update_job_status,
    _store_idempotency_token,
    _update_child_job_status_sync,
    run_async,
)
from app.services.tasks._s3 import (
    _delete_s3_batch_keys,
    _download_via_signed_url,
    _upload_batches_to_s3,
)

logger = structlog.get_logger()


def _check_large_pdf_for_chord(temp_file_path: str) -> int:
    """Check if a downloaded file is a large PDF that needs chord-based processing.

    Returns page count if large PDF (> threshold), 0 otherwise.
    """
    file_ext = Path(temp_file_path).suffix.lower()
    if file_ext != '.pdf':
        return 0

    try:
        page_count = get_pdf_page_count(temp_file_path)
    except Exception:
        return 0

    if page_count > settings.PDF_LARGE_THRESHOLD:
        return page_count
    return 0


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
    """Process a document asynchronously with Docling.

    For large PDFs (exceeding PDF_LARGE_THRESHOLD pages), dispatches a Celery
    chord for parallel batch processing. For small documents, dispatches to GPU queue.
    """
    processing_options = processing_options or {}

    if not idempotency_token:
        idempotency_token = (
            f'process_doc:{document_key}:{child_job_id or self.request.id}'
        )

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        idempotency_token=idempotency_token,
    )

    with document_trace(
        'processing',
        document_id=document_id,
        document_key=document_key,
        organization_id=organization_id,
        filename=filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        stage='orchestrator',
    ):
        if not _acquire_processing_lock(child_job_id, self.request.id):
            return {
                'success': True,
                'document_key': document_key,
                'message': 'Duplicate task skipped - already being processed by another worker',
                'deduplicated': True,
            }

        existing_result = run_async(_check_idempotency_token(idempotency_token))
        if existing_result:
            logger.info(
                'document_processing_already_completed',
                document_key=document_key,
                idempotency_token=idempotency_token,
            )
            return existing_result

        _update_child_job_status_sync(child_job_id, 'IN_PROGRESS')

        temp_file_path = None

        try:
            temp_file_path = run_async(_download_via_signed_url(document_key))
            logger.info('document_downloaded', document_key=document_key)
            _heartbeat_job(child_job_id)

            large_pdf_pages = _check_large_pdf_for_chord(temp_file_path)
            if large_pdf_pages:
                return _dispatch_large_pdf_chord(
                    temp_file_path=temp_file_path,
                    page_count=large_pdf_pages,
                    document_key=document_key,
                    parent_job_id=parent_job_id,
                    child_job_id=child_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                    idempotency_token=idempotency_token,
                )

            gpu_result = process_document_gpu_task.apply_async(
                kwargs={
                    'document_key': document_key,
                    'parent_job_id': parent_job_id,
                    'child_job_id': child_job_id,
                    'document_id': document_id,
                    'organization_id': organization_id,
                    'filename': filename,
                    'idempotency_token': idempotency_token,
                },
            )

            logger.info(
                'document_dispatched_to_gpu_queue',
                document_key=document_key,
                gpu_task_id=gpu_result.id,
            )

            return {  # noqa: TRY300
                'success': True,
                'document_key': document_key,
                'message': 'Document dispatched to GPU queue for processing',
                'gpu_task_id': gpu_result.id,
            }

        except (httpx.HTTPStatusError, RuntimeError, CoreAPIError) as e:
            error_response = _handle_task_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                _release_processing_lock(child_job_id, self.request.id)
                return error_response
            _release_processing_lock(child_job_id, self.request.id)
            raise self.retry(exc=e) from e

        except Exception as e:
            _handle_task_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            _release_processing_lock(child_job_id, self.request.id)
            raise

        finally:
            cleanup_temp_file(temp_file_path, 'temp_document')
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.process_document_gpu',
    max_retries=3,
    default_retry_delay=60,
)
def process_document_gpu_task(
    self,
    document_key: str,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict[str, Any]:
    """Process a single document with Docling on a GPU worker."""
    logger.info(
        'gpu_processing_document',
        document_key=document_key,
        task_id=self.request.id,
        child_job_id=child_job_id,
    )

    with document_trace(
        'processing',
        document_id=document_id,
        document_key=document_key,
        organization_id=organization_id,
        filename=filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        stage='gpu_worker',
    ):
        temp_file_path = None
        try:
            temp_file_path = run_async(_download_via_signed_url(document_key))
            _heartbeat_job(child_job_id)

            docling_result = process_with_docling(temp_file_path)

            result = run_async(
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

        except (httpx.HTTPStatusError, RuntimeError, CoreAPIError) as e:
            error_response = _handle_task_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            if error_response:
                _safe_update_job_status(
                    parent_job_id,
                    'FAILED',
                    context='gpu_error',
                    raise_on_error=False,
                    document_key=document_key,
                )
                return error_response
            raise self.retry(exc=e) from e

        except Exception as e:
            _handle_task_error(
                e, document_key, document_id, self.request.id, child_job_id
            )
            _safe_update_job_status(
                parent_job_id,
                'FAILED',
                context='gpu_generic_error',
                raise_on_error=False,
                document_key=document_key,
            )
            raise

        else:
            _handle_callback_success(
                child_job_id=child_job_id,
                parent_job_id=parent_job_id,
                context='after_gpu_processing',
                document_key=document_key,
            )

            success_response = {
                'success': True,
                'document_key': document_key,
                'message': 'Document processed successfully on GPU',
                'core_api_response': result,
            }

            if idempotency_token:
                run_async(
                    _store_idempotency_token(
                        idempotency_token,
                        success_response,
                        operation_type='process_document',
                        resource_id=document_id or document_key,
                    )
                )

            return success_response

        finally:
            cleanup_temp_file(temp_file_path, 'gpu_temp_document')
            langfuse_flush()


def _dispatch_large_pdf_chord(
    temp_file_path: str,
    page_count: int,
    document_key: str,
    parent_job_id: str | None,
    child_job_id: str | None,
    document_id: str | None,
    organization_id: str | None,
    filename: str | None,
    idempotency_token: str | None,
) -> dict[str, Any]:
    """Split a large PDF, upload batches to S3, and dispatch a chord to the gpu queue."""
    logger.info(
        'large_pdf_detected_dispatching_chord',
        document_key=document_key,
        page_count=page_count,
        batch_size=settings.PDF_BATCH_SIZE,
    )

    repair_timeout = max(
        settings.PDF_REPAIR_TIMEOUT_MIN,
        int(page_count * settings.PDF_REPAIR_TIMEOUT_PER_PAGE),
    )
    repaired_pdf_path = repair_pdf(temp_file_path, timeout=repair_timeout)
    processing_path = repaired_pdf_path

    batch_paths: list[str] = []
    batch_s3_keys: list[str] = []

    try:
        batch_ranges = calculate_batch_ranges(page_count, settings.PDF_BATCH_SIZE)
        batch_ranges_serialized = [[s, e] for s, e in batch_ranges]

        batch_paths = split_pdf_all_batches(processing_path, batch_ranges)

        sanitized_key = document_key.replace('/', '_')
        batch_prefix = f'tmp/batches/{sanitized_key}/{child_job_id or "no-job"}'
        batch_s3_keys = run_async(_upload_batches_to_s3(batch_paths, batch_prefix))

        batch_tasks = group(
            process_document_batch_task.s(
                batch_s3_key=batch_s3_keys[idx],
                batch_index=idx,
                start_page=start_page,
                end_page=end_page,
                child_job_id=child_job_id,
            )
            for idx, (start_page, end_page) in enumerate(batch_ranges)
        )

        callback = process_document_complete_callback.s(
            document_key=document_key,
            batch_ranges=batch_ranges_serialized,
            total_pages=page_count,
            batch_s3_keys=batch_s3_keys,
            parent_job_id=parent_job_id,
            child_job_id=child_job_id,
            document_id=document_id,
            organization_id=organization_id,
            filename=filename,
            idempotency_token=idempotency_token,
        )

        error_callback = process_document_chord_error_handler.s(
            document_key=document_key,
            document_id=document_id,
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            batch_s3_keys=batch_s3_keys,
        )

        stagger = settings.DOCUMENT_BATCH_STAGGER_SECONDS
        batch_tasks_with_error = group(
            task.set(link_error=[error_callback], countdown=idx * stagger)
            for idx, task in enumerate(batch_tasks.tasks)
        )

        chord_result = chord(batch_tasks_with_error)(callback)

        logger.info(
            'large_pdf_chord_dispatched',
            document_key=document_key,
            page_count=page_count,
            num_batches=len(batch_ranges),
            chord_id=chord_result.id,
        )

        return {
            'success': True,
            'document_key': document_key,
            'message': 'Document processing chord dispatched for large PDF',
            'chord_id': chord_result.id,
            'num_batches': len(batch_ranges),
            'total_pages': page_count,
        }
    except Exception:
        cleanup_temp_file(repaired_pdf_path, 'repaired_pdf_chord_dispatch_failed')
        for path in batch_paths:
            cleanup_temp_file(path, 'batch_file_chord_dispatch_failed')
        if batch_s3_keys:
            run_async(_delete_s3_batch_keys(batch_s3_keys))
        raise
    finally:
        cleanup_temp_file(repaired_pdf_path, 'repaired_pdf_after_upload')
        for path in batch_paths:
            cleanup_temp_file(path, 'batch_file_after_upload')


@celery_app.task(
    bind=True,
    name='tasks.process_document_batch',
    max_retries=2,
    default_retry_delay=30,
    time_limit=settings.DOCUMENT_BATCH_TIME_LIMIT,
    soft_time_limit=settings.DOCUMENT_BATCH_SOFT_TIME_LIMIT,
)
def process_document_batch_task(
    self,
    batch_s3_key: str,
    batch_index: int,
    start_page: int,
    end_page: int,
    child_job_id: str | None = None,
) -> dict[str, Any]:
    """Process a PDF batch from S3 with Docling on GPU."""
    logger.info(
        'process_document_batch_starting',
        batch_s3_key=batch_s3_key,
        batch_index=batch_index,
        start_page=start_page,
        end_page=end_page,
        task_id=self.request.id,
    )

    temp_file_path = None
    try:
        temp_file_path = run_async(
            _download_via_signed_url(batch_s3_key, f'batch_{batch_index}.pdf')
        )

        batch_output = process_single_pdf_batch(
            batch_pdf_path=temp_file_path,
            batch_index=batch_index,
            start_page=start_page,
            end_page=end_page,
        )

        logger.info(
            'process_document_batch_completed',
            batch_index=batch_index,
            task_id=self.request.id,
        )

    except Exception as e:
        logger.exception(
            'process_document_batch_failed',
            batch_index=batch_index,
            batch_s3_key=batch_s3_key,
            task_id=self.request.id,
            error=str(e),
            retry_count=self.request.retries,
        )

        if self.request.retries < self.max_retries:
            raise self.retry(exc=e) from e

        return {
            'success': False,
            'batch_index': batch_index,
            'error': str(e),
            'error_type': type(e).__name__,
        }
    else:
        _heartbeat_job(child_job_id)

        return {
            'success': True,
            'batch_index': batch_index,
            'batch_output': batch_output,
        }
    finally:
        cleanup_temp_file(temp_file_path, 'gpu_batch_file')


@celery_app.task(
    bind=True,
    name='tasks.process_document_complete_callback',
    max_retries=3,
    default_retry_delay=10,
    time_limit=300,
    soft_time_limit=270,
)
def process_document_complete_callback(
    self,
    batch_results: list[dict[str, Any]],
    document_key: str,
    batch_ranges: list[list[int]],
    total_pages: int,
    batch_s3_keys: list[str] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
    idempotency_token: str | None = None,
) -> dict[str, Any]:
    """Chord callback: merge batch results, notify Core API, and upload to S3."""
    logger.info(
        'process_document_complete_callback_received',
        document_key=document_key,
        num_batches=len(batch_results),
        total_pages=total_pages,
        child_job_id=child_job_id,
        task_id=self.request.id,
    )

    try:
        all_succeeded = all(r.get('success', False) for r in batch_results)

        if not all_succeeded:
            failed_batches = [r for r in batch_results if not r.get('success', False)]
            logger.error(
                'document_processing_some_batches_failed',
                document_key=document_key,
                failed_count=len(failed_batches),
                total_batches=len(batch_results),
                failed_errors=[r.get('error', 'unknown') for r in failed_batches],
            )

            failure_msg = (
                f'{len(failed_batches)}/{len(batch_results)} '
                f'document processing batches failed'
            )
            return _handle_callback_failure(
                document_id=document_id,
                document_key=document_key,
                child_job_id=child_job_id,
                parent_job_id=parent_job_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='BATCH_PROCESSING_PARTIAL_FAILURE',
                failure_message=failure_msg,
                failure_details={
                    'failed_batches': failed_batches,
                    'document_key': document_key,
                },
                context='after_batch_processing_failure',
            )

        batch_outputs = [r['batch_output'] for r in batch_results]
        batch_range_tuples = [(r[0], r[1]) for r in batch_ranges]

        merged_output = merge_docling_outputs(batch_outputs, batch_range_tuples)

        logger.info(
            'batch_outputs_merged_for_upload',
            document_key=document_key,
            total_texts=len(merged_output.get('texts', [])),
            total_tables=len(merged_output.get('tables', [])),
            total_pages_merged=len(merged_output.get('pages', [])),
        )

        try:
            result = run_async(
                complete_and_upload_document(
                    document_key=document_key,
                    docling_result=merged_output,
                    parent_job_id=parent_job_id,
                    document_id=document_id,
                    organization_id=organization_id,
                    filename=filename,
                )
            )

            validate_result(result)
        except Exception as upload_exc:
            logger.exception(
                'document_chord_upload_failed',
                document_key=document_key,
                error=str(upload_exc),
                task_id=self.request.id,
            )

            return _handle_callback_failure(
                document_id=document_id,
                document_key=document_key,
                child_job_id=child_job_id,
                parent_job_id=parent_job_id,
                failure_status='FAILED_PROCESSING',
                failure_reason='UPLOAD_FAILED',
                failure_message='Failed to upload merged document after batch processing',
                failure_details={
                    'error': str(upload_exc),
                    'document_key': document_key,
                    'total_pages': total_pages,
                },
                context='after_upload_failure',
            )

        _handle_callback_success(
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            context='after_successful_batch_processing',
            document_key=document_key,
        )

        success_response = {
            'success': True,
            'document_key': document_key,
            'message': 'Large document processed and uploaded successfully',
            'total_pages': total_pages,
            'num_batches': len(batch_results),
            'core_api_response': result,
        }

        if idempotency_token:
            run_async(
                _store_idempotency_token(
                    idempotency_token,
                    success_response,
                    operation_type='process_document',
                    resource_id=document_id or document_key,
                )
            )

        return success_response

    finally:
        if batch_s3_keys:
            run_async(_delete_s3_batch_keys(batch_s3_keys))


@celery_app.task(
    bind=True,
    name='tasks.process_document_chord_error_handler',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def process_document_chord_error_handler(
    self,
    request,
    exc,
    traceback,
    document_key: str = '',
    document_id: str | None = None,
    child_job_id: str | None = None,
    parent_job_id: str | None = None,
    batch_s3_keys: list[str] | None = None,
) -> dict[str, Any]:
    """Fallback error handler for document processing chord crashes."""
    logger.critical(
        'process_document_chord_error_handler_invoked',
        document_key=document_key,
        child_job_id=child_job_id,
        error=str(exc),
        failed_task_id=request.id,
        traceback=traceback,
        task_id=self.request.id,
    )

    result = _handle_callback_failure(
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        failure_status='FAILED_PROCESSING',
        failure_reason='CHORD_CRASH',
        failure_message='Document processing chord task crashed',
        failure_details={'error': str(exc), 'document_key': document_key},
        context='document_chord_error_handler',
    )

    if batch_s3_keys:
        run_async(_delete_s3_batch_keys(batch_s3_keys))

    return result
