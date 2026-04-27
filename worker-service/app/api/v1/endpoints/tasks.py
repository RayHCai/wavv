from typing import Any

import structlog
from celery.result import AsyncResult
from fastapi import APIRouter, status

from app.core.config import settings
from app.schemas.message import (
    DocumentEmbedRequest,
    DocumentMetadataRequest,
    DocumentProcessingRequest,
    PmDeleteRequest,
    PmEmbedBatchRequest,
    PmEmbedRequest,
    PmRetrievedItem,
    PmRetrieveRequest,
    PmRetrieveResponse,
    RetrievedChunk,
    RetrieveRequest,
    RetrieveResponse,
    TaskStatus,
    TaskStatusResponse,
    TaskSubmissionResponse,
)
from app.services.business_logic.pm_retrieval import retrieve_pm_chunks
from app.services.business_logic.rag_retrieval import retrieve_chunks
from app.services.celery_app import celery_app
from app.services.tasks import (
    document_metadata_task,
    embed_document_task,
    pm_delete_task,
    pm_embed_flush_task,
    pm_embed_task,
    process_document_task,
)

logger = structlog.get_logger()

router = APIRouter()


def _submit_celery_task(
    task: Any,
    kwargs: dict[str, Any],
    task_name: str,
    document_key: str,
    child_job_id: str | None,
) -> TaskSubmissionResponse:
    """Submit a Celery task and return a standardised response."""
    logger.info(
        'submitting_%s',
        task_name,
        document_key=document_key,
        child_job_id=child_job_id,
    )

    result = task.apply_async(kwargs=kwargs)

    logger.info(
        '%s_submitted',
        task_name,
        task_id=result.id,
        document_key=document_key,
        child_job_id=child_job_id,
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'{task_name.replace("_", " ").title()} submitted for document {document_key}',
    )


@router.post(
    '/document',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a document processing task',
)
async def submit_document_task(
    request: DocumentProcessingRequest,
) -> TaskSubmissionResponse:
    """Submit a document processing task via Celery."""
    return _submit_celery_task(
        task=process_document_task,
        kwargs={
            'document_key': request.document_key,
            'document_url': request.document_url,
            'processing_options': request.processing_options,
            'parent_job_id': request.parent_job_id,
            'child_job_id': request.child_job_id,
            'document_id': request.document_id,
            'organization_id': request.organization_id,
            'filename': request.filename,
        },
        task_name='document_task',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )


@router.post(
    '/document-metadata',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a document metadata extraction task',
)
async def submit_document_metadata_task(
    request: DocumentMetadataRequest,
) -> TaskSubmissionResponse:
    """Submit a document metadata extraction task via Celery."""
    return _submit_celery_task(
        task=document_metadata_task,
        kwargs={
            'document_id': request.document_id,
            'document_key': request.document_key,
            'document_url': request.document_url,
            'organization_id': request.organization_id,
            'parent_job_id': request.parent_job_id,
            'child_job_id': request.child_job_id,
            'filename': request.filename,
            'original_filename': request.original_filename,
            'source': request.source,
        },
        task_name='document_metadata_task',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )


@router.get(
    '/{task_id}',
    response_model=TaskStatusResponse,
    summary='Get task status and result',
)
async def get_task_status(task_id: str) -> TaskStatusResponse:
    """
    Get the status and result of a task.

    Args:
        task_id: Unique task identifier

    Returns:
        Task status response with current state and result if completed

    Raises:
        HTTPException: If task is not found
    """
    logger.info('getting_task_status', task_id=task_id)

    # Get task result from Celery
    result = AsyncResult(task_id, app=celery_app)

    # Check if task exists
    if result.state == 'PENDING' and not result.info:
        # Task may not exist or is truly pending
        # Celery returns PENDING for unknown tasks
        logger.warning('task_not_found_or_pending', task_id=task_id)

    response_data: dict = {
        'task_id': task_id,
        'status': TaskStatus(result.state),
    }

    # Add result or error information based on state
    if result.successful():
        response_data['result'] = result.result
    elif result.failed():
        response_data['error'] = str(result.info)
        if hasattr(result.info, '__traceback__'):
            response_data['traceback'] = str(result.traceback)

    # Add timing information if available
    if hasattr(result, 'date_done') and result.date_done:
        response_data['completed_at'] = result.date_done

    logger.info('task_status_retrieved', task_id=task_id, status=result.state)

    return TaskStatusResponse(**response_data)


@router.delete(
    '/{task_id}',
    status_code=status.HTTP_200_OK,
    summary='Revoke/cancel a task',
)
async def revoke_task(task_id: str, terminate: bool = False) -> dict[str, str]:
    """
    Revoke (cancel) a task.

    Args:
        task_id: Unique task identifier
        terminate: If True, terminate the task immediately (use with caution for ML tasks)

    Returns:
        Success message
    """
    logger.info('revoking_task', task_id=task_id, terminate=terminate)

    celery_app.control.revoke(task_id, terminate=terminate)

    logger.info('task_revoked', task_id=task_id)

    return {
        'message': f'Task {task_id} has been revoked',
        'task_id': task_id,
        'terminated': str(terminate),
    }


@router.post(
    '/document-embed',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a document embedding task',
)
async def submit_document_embed_task(
    request: DocumentEmbedRequest,
) -> TaskSubmissionResponse:
    """Submit a document embedding task."""
    return _submit_celery_task(
        task=embed_document_task,
        kwargs={
            'document_id': request.document_id,
            'document_key': request.document_key,
            'document_url': request.document_url,
            'organization_id': request.organization_id,
            'embedding_options': request.embedding_options,
            'parent_job_id': request.parent_job_id,
            'child_job_id': request.child_job_id,
            'sharepoint_site_id': request.sharepoint_site_id,
            'filename': request.filename,
            'original_filename': request.original_filename,
            'resume': request.resume,
            'collection_name': request.collection_name,
        },
        task_name='document_embed_task',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )


@router.post(
    '/retrieve-internal',
    response_model=RetrieveResponse,
    status_code=status.HTTP_200_OK,
    summary='Retrieve from internal client document collection',
)
async def retrieve_internal(
    request: RetrieveRequest,
) -> RetrieveResponse:
    """Retrieve relevant chunks from the internal client document collection (TaxDocuments)."""
    logger.info(
        'retrieve_internal_request_received',
        query=request.query,
        organization_id=request.organization_id,
        top_k=request.top_k,
    )

    result = await retrieve_chunks(
        query=request.query,
        organization_id=request.organization_id,
        collection_name=settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME,
        top_k=request.top_k,
    )

    return RetrieveResponse(
        query=result['query'],
        chunks=[RetrievedChunk(**c) for c in result['chunks']],
        metadata=result['metadata'],
    )


@router.post(
    '/retrieve-external',
    response_model=RetrieveResponse,
    status_code=status.HTTP_200_OK,
    summary='Retrieve from external tax research collection',
)
async def retrieve_external(
    request: RetrieveRequest,
) -> RetrieveResponse:
    """Retrieve relevant chunks from the external tax research collection (TaxLibrary).

    Shell endpoint — returns empty results until the TaxLibrary collection is populated.
    """
    return RetrieveResponse(
        query=request.query,
        chunks=[],
        metadata={'collection': settings.WEAVIATE_TAX_RESEARCH_COLLECTION_NAME},
    )


# ---------------------------------------------------------------------------
# Project Management endpoints
# ---------------------------------------------------------------------------


@router.post(
    '/pm-embed',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a PM entity embedding (upsert) task',
)
async def submit_pm_embed_task(
    request: PmEmbedRequest,
) -> TaskSubmissionResponse:
    """Submit a PM entity for embedding into the ProjectManagement collection."""
    logger.info(
        'submitting_pm_embed',
        entity_id=request.entity_id,
        entity_type=request.entity_type,
        organization_id=request.organization_id,
    )

    result = pm_embed_task.apply_async(
        kwargs={
            'entity_id': request.entity_id,
            'entity_type': request.entity_type,
            'organization_id': request.organization_id,
            'data': request.data,
        },
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'PM embed submitted for {request.entity_type} {request.entity_id}',
    )


@router.post(
    '/pm-embed-batch',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit multiple PM entities for batch embedding',
)
async def submit_pm_embed_batch_task(
    request: PmEmbedBatchRequest,
) -> TaskSubmissionResponse:
    """Buffer multiple PM entities for batch embedding in one call.

    Used by admin re-embed to avoid N individual HTTP round-trips.
    All entities are written to the Redis buffer and a flush is scheduled.
    """
    import json as _json

    from app.services.redis_pool import get_sync_redis
    from app.services.tasks import (
        _PM_BUFFER_KEY,
        _PM_FLUSH_COUNTDOWN,
        _PM_FLUSH_FLAG_KEY,
    )

    logger.info(
        'submitting_pm_embed_batch',
        organization_id=request.organization_id,
        entity_count=len(request.entities),
    )

    r = get_sync_redis()
    buffer_key = f'{_PM_BUFFER_KEY}:{request.organization_id}'
    flush_flag = f'{_PM_FLUSH_FLAG_KEY}:{request.organization_id}'

    pipe = r.pipeline()
    for entity in request.entities:
        payload = _json.dumps(
            {
                'entity_id': entity.entity_id,
                'entity_type': entity.entity_type,
                'data': entity.data,
            }
        )
        pipe.hset(buffer_key, entity.entity_id, payload)
    pipe.execute()

    # Schedule flush if not already scheduled
    was_set = r.set(flush_flag, '1', nx=True, ex=_PM_FLUSH_COUNTDOWN + 10)
    if was_set:
        pm_embed_flush_task.apply_async(
            kwargs={'organization_id': request.organization_id},
            countdown=_PM_FLUSH_COUNTDOWN,
        )

    return TaskSubmissionResponse(
        task_id='batch',
        status=TaskStatus.PENDING,
        message=f'Buffered {len(request.entities)} PM entities for batch embed',
    )


@router.post(
    '/pm-delete',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a PM entity deletion task',
)
async def submit_pm_delete_task(
    request: PmDeleteRequest,
) -> TaskSubmissionResponse:
    """Submit a PM entity for deletion from the ProjectManagement collection."""
    logger.info(
        'submitting_pm_delete',
        entity_id=request.entity_id,
        entity_type=request.entity_type,
        organization_id=request.organization_id,
    )

    result = pm_delete_task.apply_async(
        kwargs={
            'entity_id': request.entity_id,
            'entity_type': request.entity_type,
            'organization_id': request.organization_id,
        },
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'PM delete submitted for {request.entity_type} {request.entity_id}',
    )


@router.post(
    '/retrieve-pm',
    response_model=PmRetrieveResponse,
    status_code=status.HTTP_200_OK,
    summary='Retrieve from ProjectManagement collection',
)
async def retrieve_pm(
    request: PmRetrieveRequest,
) -> PmRetrieveResponse:
    """Retrieve relevant PM entities (projects, tasks, comments) via hybrid search."""
    logger.info(
        'retrieve_pm_request',
        query=request.query,
        organization_id=request.organization_id,
        top_k=request.top_k,
    )

    result = await retrieve_pm_chunks(
        query=request.query,
        organization_id=request.organization_id,
        top_k=request.top_k,
    )

    return PmRetrieveResponse(
        query=result['query'],
        items=[PmRetrievedItem(**item) for item in result['items']],
        metadata=result['metadata'],
    )
