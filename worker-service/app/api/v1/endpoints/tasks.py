import modal
import structlog
from celery.result import AsyncResult
from fastapi import APIRouter, HTTPException, status

from app.schemas.message import (
    ChatRequest,
    DocumentEmbedRequest,
    DocumentProcessingRequest,
    TaskStatus,
    TaskStatusResponse,
    TaskSubmissionResponse,
)
from app.services.celery_app import celery_app
from app.services.tasks import (
    embed_document_task,
    process_chat_task,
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
    Submit a document processing task via Modal (GPU).

    Dispatches the task to Modal's GPU infrastructure instead of Celery.
    The Modal function handles the full lifecycle: download, Docling processing,
    upload to S3, and Core API status updates.

    Args:
        request: Document processing request

    Returns:
        Task submission response with Modal call ID
    """
    logger.info(
        'submitting_document_task_to_modal',
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    try:
        fn = modal.Function.from_name(
            'wavv-document-processor', 'process_document_modal'
        )
        call = fn.spawn(
            document_key=request.document_key,
            document_url=request.document_url,
            processing_options=request.processing_options,
            parent_job_id=request.parent_job_id,
            child_job_id=request.child_job_id,
            document_id=request.document_id,
            organization_id=request.organization_id,
            filename=request.filename,
        )
    except Exception as e:
        logger.exception(
            'modal_dispatch_failed',
            document_key=request.document_key,
            error=str(e),
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f'Failed to dispatch document processing to Modal: {e}',
        ) from e

    logger.info(
        'document_task_submitted_to_modal',
        call_id=call.object_id,
        document_key=request.document_key,
        child_job_id=request.child_job_id,
    )

    return TaskSubmissionResponse(
        task_id=call.object_id,
        status=TaskStatus.PENDING,
        message=f'Document processing task submitted to Modal for document {request.document_key}',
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
    '/chat',
    response_model=TaskSubmissionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary='Submit a chat processing task',
)
async def submit_chat_task(
    request: ChatRequest,
) -> TaskSubmissionResponse:
    """
    Submit a chat processing task.

    Args:
        request: Chat processing request

    Returns:
        Task submission response with task ID
    """
    logger.info(
        'submitting_chat_task',
        chat_id=request.chat_id,
        user_id=request.user_id,
        message=request.message,
    )

    result = process_chat_task.apply_async(
        kwargs={
            'chat_id': request.chat_id,
            'user_id': request.user_id,
            'message': request.message,
            'organization_id': request.organization_id,
            'created_at': request.created_at,
            'external_search_enabled': request.external_search_enabled,
        }
    )

    logger.info(
        'chat_task_submitted',
        task_id=result.id,
        chat_id=request.chat_id,
    )

    return TaskSubmissionResponse(
        task_id=result.id,
        status=TaskStatus.PENDING,
        message=f'Chat processing task submitted for chat {request.chat_id}',
    )
