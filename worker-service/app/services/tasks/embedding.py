"""Document embedding Celery tasks (chunking + VoyageAI + Weaviate)."""

from pathlib import Path
from typing import Any

import structlog
from celery import chord, group

from app.core.config import settings
from app.services.business_logic.document_utils import (
    cleanup_temp_file,
    load_docling_json,
)
from app.services.celery_app import celery_app
from app.services.langfuse_client import document_trace
from app.services.langfuse_client import flush as langfuse_flush
from app.services.tasks._errors import _handle_task_error
from app.services.tasks._helpers import (
    _acquire_processing_lock,
    _handle_callback_failure,
    _handle_callback_success,
    _heartbeat_job,
    _release_processing_lock,
    _safe_update_job_status,
    run_async,
)
from app.services.tasks._s3 import _download_via_signed_url

logger = structlog.get_logger()


def _resolve_existing_chunks(
    document_id: str,
    organization_id: str,
    resume: bool,
    collection_name: str | None = None,
) -> set[str]:
    """Handle existing chunks: fetch IDs when resuming, delete otherwise."""
    from app.services.business_logic.document_embedder import (
        delete_document_from_weaviate,
        get_existing_chunk_ids_from_weaviate,
    )

    if resume:
        existing = run_async(
            get_existing_chunk_ids_from_weaviate(
                document_id, organization_id, collection_name=collection_name
            )
        )
        logger.info(
            'resume_mode_existing_chunks',
            document_id=document_id,
            existing_chunk_count=len(existing),
        )
        return existing

    try:
        run_async(
            delete_document_from_weaviate(
                document_id, organization_id, collection_name=collection_name
            )
        )
    except Exception as e:
        logger.exception(
            'failed_to_delete_existing_chunks_continuing',
            document_id=document_id,
            error=str(e),
        )
    return set()


def _load_and_split_chunks(
    file_path: str,
    document_id: str,
    embedding_options: dict[str, Any],
    existing_chunk_ids: set[str],
    resume: bool,
    filename: str | None = None,
    original_filename: str | None = None,
    organization_id: str = '',
) -> tuple[list[Any], list[Any]]:
    """Load docling JSON, chunk, split by level, and filter already-embedded chunks."""
    from app.services.business_logic.document_embedder import chunk_docling_document
    from app.services.business_logic.metadata_extractor import extract_document_metadata
    from app.services.business_logic.patterns import (
        CHUNK_LEVEL_DOCUMENT,
        CHUNK_LEVEL_SECTION,
        CHUNK_LEVEL_TEXT,
    )

    docling_json = load_docling_json(file_path)

    effective_filename = original_filename or filename

    if effective_filename and effective_filename.lower().endswith('.json'):
        stem = Path(effective_filename).stem
        metadata_dict = docling_json.get('metadata', {})
        is_excel = 'sheets' in metadata_dict or 'sheet_names' in metadata_dict
        ext = '.xlsx' if is_excel else '.pdf'
        effective_filename = f'{stem}{ext}'

    # Phase 2: Regex structural extraction
    structural_hint = None
    if settings.ENABLE_REGEX_STRUCTURAL_EXTRACTION:
        from app.services.business_logic.regex_metadata_extractor import (
            extract_structural_metadata,
        )

        structural_hint = extract_structural_metadata(docling_json, effective_filename)

    # Phase 4: Document-type classification
    doc_category = 'tax_return'
    if settings.ENABLE_DOC_TYPE_CLASSIFIER:
        from app.services.business_logic.document_classifier import classify_document

        classification = run_async(classify_document(docling_json, effective_filename))
        doc_category = classification.doc_category

    metadata = run_async(
        extract_document_metadata(
            docling_json, effective_filename, structural_hint=structural_hint
        )
    )
    if effective_filename:
        metadata.original_filename = effective_filename

    from app.services.business_logic.document_router import classify_document_track

    doc_category = classify_document_track(metadata, classifier_category=doc_category)

    if organization_id and metadata.entity_references:
        from app.services.business_logic.entity_resolver import (
            resolve_entity_references,
        )

        try:
            run_async(resolve_entity_references(metadata, organization_id, document_id))
        except Exception:
            logger.warning(
                'entity_resolution_failed_continuing',
                document_id=document_id,
                entity_refs_count=len(metadata.entity_references),
            )

    chunks = run_async(
        chunk_docling_document(
            docling_json=docling_json,
            document_id=document_id,
            target_tokens=embedding_options.get(
                'target_tokens', settings.CHUNK_TARGET_TOKENS
            ),
            overlap_tokens=embedding_options.get(
                'overlap_tokens', settings.CHUNK_OVERLAP_TOKENS
            ),
            metadata=metadata,
            doc_category=doc_category,
        )
    )

    non_embeddable = [
        c
        for c in chunks
        if c.chunk_level in (CHUNK_LEVEL_DOCUMENT, CHUNK_LEVEL_SECTION)
    ]
    embeddable = [c for c in chunks if c.chunk_level == CHUNK_LEVEL_TEXT]

    logger.info(
        'chunks_split_for_embedding',
        document_id=document_id,
        non_embeddable=len(non_embeddable),
        embeddable=len(embeddable),
    )

    if resume and existing_chunk_ids:
        embeddable = [c for c in embeddable if c.chunk_id not in existing_chunk_ids]
        non_embeddable = [
            c for c in non_embeddable if c.chunk_id not in existing_chunk_ids
        ]
        logger.info(
            'resume_filtered_chunks',
            document_id=document_id,
            embeddable_remaining=len(embeddable),
            non_embeddable_remaining=len(non_embeddable),
        )

    return embeddable, non_embeddable


@celery_app.task(
    bind=True,
    name='tasks.embed_document',
    max_retries=3,
    default_retry_delay=60,
    time_limit=3600,
    soft_time_limit=3300,
)
def embed_document_task(
    self,
    document_id: str,
    document_key: str,
    document_url: str,
    organization_id: str,
    embedding_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    child_job_id: str | None = None,
    sharepoint_site_id: str | None = None,  # noqa: ARG001 — kept for Celery kwargs contract
    filename: str | None = None,
    original_filename: str | None = None,
    resume: bool = False,
    collection_name: str | None = None,
) -> dict[str, Any]:
    """Orchestrator task for document embedding using fan-out chord pattern."""
    from app.services.business_logic.document_embedder import (
        insert_chunks_to_vector_db,
        serialize_chunk,
    )
    from app.services.weaviate_client import (
        create_weaviate_client,
        ensure_tenant_exists,
        wait_for_shard_ready,
    )

    embedding_options = embedding_options or {}

    logger.info(
        'embedding_document_orchestrator',
        document_id=document_id,
        document_key=document_key,
        document_url=document_url,
        organization_id=organization_id,
        task_id=self.request.id,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        filename=filename,
        resume=resume,
    )

    with document_trace(
        'embedding',
        document_id=document_id,
        organization_id=organization_id,
        document_key=document_key,
        filename=filename,
        original_filename=original_filename,
        parent_job_id=parent_job_id,
        child_job_id=child_job_id,
        resume=resume,
        stage='orchestrator',
    ):
        if not _acquire_processing_lock(child_job_id, self.request.id):
            return {
                'success': True,
                'document_key': document_key,
                'message': 'Duplicate task skipped - already being processed by another worker',
                'deduplicated': True,
            }

        _safe_update_job_status(
            child_job_id, 'IN_PROGRESS', context='to_in_progress', log_level='exception'
        )

        try:
            effective_collection = collection_name or settings.WEAVIATE_COLLECTION_NAME

            existing_chunk_ids = _resolve_existing_chunks(
                document_id,
                organization_id,
                resume,
                collection_name=effective_collection,
            )
            _heartbeat_job(child_job_id)

            file_path = run_async(_download_via_signed_url(document_key))
            _heartbeat_job(child_job_id)

            try:
                embeddable_chunks, non_embeddable_chunks = _load_and_split_chunks(
                    file_path,
                    document_id,
                    embedding_options,
                    existing_chunk_ids,
                    resume,
                    filename=filename,
                    original_filename=original_filename,
                    organization_id=organization_id,
                )

                wv_client = create_weaviate_client()
                try:
                    _collection = wv_client.collections.get(effective_collection)
                    ensure_tenant_exists(_collection, organization_id)

                    if not wait_for_shard_ready(_collection, organization_id):
                        msg = f'Weaviate shard for tenant {organization_id} never became ready after warmup retries'
                        raise RuntimeError(msg)
                finally:
                    wv_client.close()
                _heartbeat_job(child_job_id)

                if non_embeddable_chunks:
                    try:
                        run_async(
                            insert_chunks_to_vector_db(
                                non_embeddable_chunks,
                                organization_id,
                                collection_name=effective_collection,
                            )
                        )
                    except Exception as _non_embed_err:
                        logger.exception(
                            'non_embeddable_chunk_insert_failed_continuing',
                            error=str(_non_embed_err),
                            document_id=document_id,
                            non_embeddable_count=len(non_embeddable_chunks),
                        )
                    _heartbeat_job(child_job_id)

                if not embeddable_chunks:
                    logger.info(
                        'no_embeddable_chunks_remaining',
                        document_id=document_id,
                        resume=resume,
                    )
                    _handle_callback_success(
                        child_job_id=child_job_id,
                        parent_job_id=parent_job_id,
                        context='no_embeddable_chunks',
                        document_key=document_key,
                        document_id=document_id,
                    )
                    return {
                        'success': True,
                        'document_key': document_key,
                        'message': 'No embeddable chunks to process (all already embedded)',
                    }

                batch_size = settings.EMBEDDING_BATCH_SIZE
                if embeddable_chunks:
                    sample = embeddable_chunks[0]
                    logger.info(
                        'pre_serialize_debug',
                        jurisdictions=sample.jurisdictions,
                        resolved_entity_id=sample.resolved_entity_id,
                        document_category=sample.document_category,
                    )
                serialized_chunks = [serialize_chunk(c) for c in embeddable_chunks]
                batches = [
                    serialized_chunks[i : i + batch_size]
                    for i in range(0, len(serialized_chunks), batch_size)
                ]

                logger.info(
                    'dispatching_embedding_chord',
                    document_id=document_id,
                    total_embeddable=len(embeddable_chunks),
                    num_batches=len(batches),
                    batch_size=batch_size,
                )

                batch_tasks = group(
                    embed_chunk_batch_task.s(
                        chunk_dicts=batch,
                        organization_id=organization_id,
                        child_job_id=child_job_id,
                        document_id=document_id,
                        collection_name=effective_collection,
                    )
                    for batch in batches
                )

                callback = embedding_complete_callback.s(
                    document_id=document_id,
                    document_key=document_key,
                    child_job_id=child_job_id,
                    organization_id=organization_id,
                    parent_job_id=parent_job_id,
                )

                error_callback = embedding_chord_error_handler.s(
                    document_id=document_id,
                    document_key=document_key,
                    child_job_id=child_job_id,
                    parent_job_id=parent_job_id,
                )

                batch_tasks = group(
                    task.set(link_error=[error_callback]) for task in batch_tasks.tasks
                )

                result = chord(batch_tasks)(callback)

                return {
                    'success': True,
                    'document_key': document_key,
                    'message': 'Embedding chord dispatched',
                    'chord_id': result.id,
                    'num_batches': len(batches),
                    'total_embeddable_chunks': len(embeddable_chunks),
                }

            finally:
                cleanup_temp_file(file_path, 'docling_json')

        except Exception as e:
            error_response = _handle_task_error(
                e,
                document_key,
                document_id,
                self.request.id,
                child_job_id,
                parent_job_id,
            )
            _release_processing_lock(child_job_id, self.request.id)
            if error_response:
                return error_response
            raise

        finally:
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.embed_chunk_batch',
    max_retries=2,
    default_retry_delay=30,
    time_limit=settings.EMBEDDING_BATCH_TIME_LIMIT,
    soft_time_limit=settings.EMBEDDING_BATCH_SOFT_TIME_LIMIT,
)
def embed_chunk_batch_task(
    self,
    chunk_dicts: list[dict[str, Any]],
    organization_id: str,
    child_job_id: str | None = None,
    document_id: str | None = None,
    collection_name: str | None = None,
) -> dict[str, Any]:
    """Embed and insert a batch of chunks (~20) into Weaviate."""
    from app.services.business_logic.document_embedder import embed_chunks_batch

    if not document_id and chunk_dicts:
        document_id = chunk_dicts[0].get('document_id')

    logger.info(
        'embed_chunk_batch_starting',
        batch_size=len(chunk_dicts),
        organization_id=organization_id,
        document_id=document_id,
        task_id=self.request.id,
    )

    with document_trace(
        'embedding',
        document_id=document_id,
        organization_id=organization_id,
        child_job_id=child_job_id,
        stage='chunk_batch_worker',
        batch_size=len(chunk_dicts),
    ):
        try:
            result = run_async(
                embed_chunks_batch(
                    chunk_dicts, organization_id, collection_name=collection_name
                )
            )

            logger.info(
                'embed_chunk_batch_completed',
                batch_size=len(chunk_dicts),
                task_id=self.request.id,
                result=result,
            )

        except Exception as e:
            logger.exception(
                'embed_chunk_batch_failed',
                batch_size=len(chunk_dicts),
                task_id=self.request.id,
                error=str(e),
                retry_count=self.request.retries,
            )

            if self.request.retries < self.max_retries:
                raise self.retry(exc=e) from e

            return {
                'success': False,
                'error': str(e),
                'error_type': type(e).__name__,
                'batch_size': len(chunk_dicts),
            }
        else:
            _heartbeat_job(child_job_id)
            return result
        finally:
            langfuse_flush()


@celery_app.task(
    bind=True,
    name='tasks.embedding_complete_callback',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def embedding_complete_callback(
    self,
    batch_results: list[dict[str, Any]],
    document_id: str,
    document_key: str,
    child_job_id: str | None = None,
    organization_id: str | None = None,
    parent_job_id: str | None = None,
) -> dict[str, Any]:
    """Chord callback: receives results from all batch tasks."""
    logger.info(
        'embedding_complete_callback_received',
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        organization_id=organization_id,
        num_batches=len(batch_results),
        task_id=self.request.id,
    )

    all_succeeded = all(r.get('success', False) for r in batch_results)

    if all_succeeded:
        total_embedded = sum(r.get('embedded_count', 0) for r in batch_results)
        total_inserted = sum(r.get('inserted_count', 0) for r in batch_results)

        logger.info(
            'all_batches_succeeded',
            document_id=document_id,
            total_embedded=total_embedded,
            total_inserted=total_inserted,
        )

        _handle_callback_success(
            child_job_id=child_job_id,
            parent_job_id=parent_job_id,
            context='after_successful_embedding',
            document_key=document_key,
            document_id=document_id,
            total_embedded=total_embedded,
        )

        return {
            'success': True,
            'document_id': document_id,
            'document_key': document_key,
            'total_embedded': total_embedded,
            'total_inserted': total_inserted,
            'message': 'All embedding batches completed successfully',
        }

    failed_batches = [r for r in batch_results if not r.get('success', False)]
    logger.error(
        'some_batches_failed',
        document_id=document_id,
        document_key=document_key,
        failed_count=len(failed_batches),
        total_batches=len(batch_results),
        failed_errors=[r.get('error', 'unknown') for r in failed_batches],
    )

    failure_msg = f'{len(failed_batches)}/{len(batch_results)} batches failed'
    return _handle_callback_failure(
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        failure_status='FAILED_EMBEDDING',
        failure_reason='BATCH_EMBEDDING_PARTIAL_FAILURE',
        failure_message=failure_msg,
        failure_details={
            'failed_batches': failed_batches,
            'document_key': document_key,
        },
        context='after_partial_batch_failure',
    )


@celery_app.task(
    bind=True,
    name='tasks.embedding_chord_error_handler',
    max_retries=3,
    default_retry_delay=10,
    time_limit=60,
    soft_time_limit=45,
)
def embedding_chord_error_handler(
    self,
    request,
    exc,
    traceback,
    document_id: str = '',
    document_key: str = '',
    child_job_id: str | None = None,
    parent_job_id: str | None = None,
) -> dict[str, Any]:
    """Fallback error handler for embedding chord crashes."""
    logger.critical(
        'embedding_chord_error_handler_invoked',
        document_id=document_id,
        document_key=document_key,
        child_job_id=child_job_id,
        error=str(exc),
        failed_task_id=request.id,
        traceback=traceback,
        task_id=self.request.id,
    )

    return _handle_callback_failure(
        document_id=document_id or None,
        document_key=document_key,
        child_job_id=child_job_id,
        parent_job_id=parent_job_id,
        failure_status='FAILED_EMBEDDING',
        failure_reason='CHORD_CRASH',
        failure_message='Embedding chord task crashed',
        failure_details={'error': str(exc), 'document_key': document_key},
        context='chord_error_handler',
    )
