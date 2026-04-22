import structlog
from celery.result import AsyncResult
from fastapi import APIRouter, status

from app.core.config import settings
from app.schemas.message import (
    DocumentEmbedRequest,
    DocumentMetadataRequest,
    DocumentProcessingRequest,
    RetrievedChunk,
    RetrieveRequest,
    RetrieveResponse,
    TaskStatus,
    TaskStatusResponse,
    TaskSubmissionResponse,
)
from app.services.business_logic.rag_retrieval import retrieve_chunks
from app.services.celery_app import celery_app
from app.services.tasks import (
    document_metadata_task,
    embed_document_task,
    process_document_task,
)

logger = structlog.get_logger()

router = APIRouter()


@router.post(
    '/document',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a document processing task',
)
async def submit_document_task(
    request: DocumentProcessingRequest,
) -> TaskSubmissionResponse:
    """
    Submit a document processing task via Celery.

    Dispatches the orchestrator task to the default queue. The orchestrator
    downloads the document, checks size, and routes to the gpu queue for
    Docling processing (either as a single task or a chord of batch tasks).

    Args:
        request: Document processing request

    Returns:
        Task submission response with Celery task ID
    """
    logger.info(
        'submitting_document_task',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    result = process_document_task.apply_async(
        kwargs={
            'document_key': request.document_key,
            'document_url': request.document_url,
            'processing_options': request.processing_options,
            'parent_job_id': request.parent_job_id,
            'child_job_id': request.child_job_id,
            'document_id': request.document_id,
            'organization_id': request.organization_id,
            'filename': request.filename,
        }
    )

    logger.info(
        'document_task_submitted',
        task_id=result.id,
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'Document processing task submitted for document {request.document_key}',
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
    """
    Submit a document metadata extraction task via Celery.

    Args:
        request: Document metadata request

    Returns:
        Task submission response with Celery task ID
    """
    logger.info(
        'submitting_document_metadata_task',
        document_id=request.document_id,
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    result = document_metadata_task.apply_async(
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
        }
    )

    logger.info(
        'document_metadata_task_submitted',
        task_id=result.id,
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'Document metadata task submitted for document {request.document_key}',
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
    """
    Submit a document embedding task.

    Args:
        request: Document embedding request

    Returns:
        Task submission response with task ID
    """
    logger.info(
        'submitting_document_embed_task',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    result = embed_document_task.apply_async(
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
        }
    )

    logger.info(
        'document_embed_task_submitted',
        task_id=result.id,
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'Document embedding task submitted for document {request.document_key}',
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
    """Retrieve relevant chunks from the external tax research collection (TaxLibrary)."""
    logger.info(
        'retrieve_external_request_received',
        query=request.query,
        organization_id=request.organization_id,
        top_k=request.top_k,
    )

    result = await retrieve_chunks(
        query=request.query,
        organization_id=request.organization_id,
        collection_name=settings.WEAVIATE_TAX_RESEARCH_COLLECTION_NAME,
        top_k=request.top_k,
    )

    return RetrieveResponse(
        query=result['query'],
        chunks=[RetrievedChunk(**c) for c in result['chunks']],
        metadata=result['metadata'],
    )
