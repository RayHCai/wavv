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
            # Handle both camelCase (from API) and snake_case field names
            message_data = message_body.get('data', message_body)
            completion_message = WorkerCompletionMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_worker_completion_message', error=str(e))
            msg = f'Invalid worker completion message: {e!s}'
            raise ValueError(msg) from e

        document_id = completion_message.document_id
        s3_key = completion_message.s3_key
        ocr_s3_key = completion_message.ocr_s3_key
        sharepoint_site_id = completion_message.sharepoint_site_id

        logger.info(
            'processing_worker_completion',
            document_id=document_id,
            s3_key=s3_key,
            ocr_s3_key=ocr_s3_key,
            sharepoint_site_id=sharepoint_site_id,
        )

        # Only delete original files that came from SharePoint
        # (indicated by presence of sharepoint_site_id)
        # Keep the OCR processed file (ocr_s3_key)
        should_delete = sharepoint_site_id is not None

        s3_deleted = False
        deletion_error = None

        if should_delete:
            try:
                # Delete the original file from S3
                s3_deleted = await self.s3_service.delete_file(
                    bucket=settings.S3_UPLOAD_BUCKET,
                    key=s3_key,
                )

                # TODO: Send request to core API to inform that the file has been deleted
                if s3_deleted:
                    logger.info(
                        'sharepoint_file_deleted_after_processing',
                        document_id=document_id,
                        s3_key=s3_key,
                        ocr_s3_key=ocr_s3_key,
                        sharepoint_site_id=sharepoint_site_id,
                    )
                else:
                    deletion_error = 'Failed to delete file from S3'
                    logger.warning(
                        'sharepoint_file_deletion_failed',
                        document_id=document_id,
                        s3_key=s3_key,
                    )

            except Exception as e:
                deletion_error = f'S3 deletion error: {e!s}'
                logger.exception(
                    'sharepoint_file_deletion_error',
                    document_id=document_id,
                    s3_key=s3_key,
                    error=str(e),
                )
                # Don't fail the message processing if deletion fails
                # The file will remain in S3 but processing succeeded

        else:
            logger.info(
                'skipping_file_deletion',
                document_id=document_id,
                s3_key=s3_key,
                sharepoint_site_id=sharepoint_site_id,
                reason='Not from SharePoint (only deleting original SharePoint files)',
            )

        return ProcessingResult(
            success=True,
            message_type='worker_completion',
            details={
                'document_id': document_id,
                's3_key': s3_key,
                'ocr_s3_key': ocr_s3_key,
                'sharepoint_site_id': sharepoint_site_id,
                's3_deleted': s3_deleted,
                'deletion_error': deletion_error,
            },
        )
