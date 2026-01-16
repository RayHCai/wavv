"""
Worker completion handler for processing worker service completion events from SQS.
Implements the MessageHandlerProtocol.
"""
from typing import Any, Dict

import structlog

from app.core.config import settings
from app.handlers.protocol import ProcessingResult
from app.schemas.worker import WorkerCompletionMessage
from app.services.s3_service import S3Service

logger = structlog.get_logger()


class WorkerCompletionHandler:
    """
    Handler for worker completion events received via SQS.
    Implements the MessageHandlerProtocol.

    Processes completion events from the Worker Service and performs cleanup
    tasks like deleting processed files from S3.
    """

    def __init__(self):
        """Initialize the handler with S3 service."""
        self.s3_service = S3Service()

    async def handle_message(self, message_body: Dict[str, Any]) -> ProcessingResult:
        """
        Process worker completion message.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure

        Raises:
            ValueError: For invalid message schema (will cause message deletion)
            Exception: For retryable errors (message left in queue)
        """
        # Parse and validate message
        try:
            completion_message = WorkerCompletionMessage(**message_body)
        except Exception as e:
            logger.exception('invalid_worker_completion_message', error=str(e))
            msg = f'Invalid worker completion message: {e!s}'
            raise ValueError(msg) from e

        task_id = completion_message.task_id
        document_key = completion_message.document_key
        status = completion_message.status
        source = completion_message.source

        logger.info(
            'processing_worker_completion',
            task_id=task_id,
            document_key=document_key,
            status=status,
            source=source,
        )

        # Only delete files that were successfully processed
        # and originated from SharePoint (user uploads might be kept)
        should_delete = status == 'success' and source == 'sharepoint'

        s3_deleted = False
        deletion_error = None

        if should_delete:
            try:
                # Delete the file from S3
                s3_deleted = await self.s3_service.delete_file(
                    bucket=settings.S3_UPLOAD_BUCKET,
                    key=document_key,
                )

                # TODO: Send request to core API to inform that the file has been deleted
                if s3_deleted:
                    logger.info(
                        'sharepoint_file_deleted_after_processing',
                        task_id=task_id,
                        document_key=document_key,
                        chunks_created=completion_message.chunks_created,
                        processing_duration=completion_message.processing_duration_seconds,
                    )
                else:
                    deletion_error = 'Failed to delete file from S3'
                    logger.warning(
                        'sharepoint_file_deletion_failed',
                        task_id=task_id,
                        document_key=document_key,
                    )

            except Exception as e:
                deletion_error = f'S3 deletion error: {e!s}'
                logger.exception(
                    'sharepoint_file_deletion_error',
                    task_id=task_id,
                    document_key=document_key,
                    error=str(e),
                )
                # Don't fail the message processing if deletion fails
                # The file will remain in S3 but processing succeeded

        else:
            logger.info(
                'skipping_file_deletion',
                task_id=task_id,
                document_key=document_key,
                status=status,
                source=source,
                reason=f'Status: {status}, Source: {source} (only deleting successful SharePoint files)',
            )

        return ProcessingResult(
            success=True,
            message_type='worker_completion',
            details={
                'task_id': task_id,
                'document_key': document_key,
                'status': status,
                'source': source,
                's3_deleted': s3_deleted,
                'deletion_error': deletion_error,
                'chunks_created': completion_message.chunks_created,
                'processing_duration_seconds': completion_message.processing_duration_seconds,
            },
        )
