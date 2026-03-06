"""
Handler for document re-process events received via SQS.
"""

from __future__ import annotations

from typing import Any

import structlog

from app.core.exceptions import WorkerServiceError
from app.handlers.protocol import ProcessingResult
from app.schemas.reprocess import ReprocessDocumentMessage
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


def _validate_worker_response(response: dict[str, Any]) -> None:
    """Validate worker service response and raise if failed."""
    if not response.get('success', False):
        raise WorkerServiceError(
            message='Worker service processing request failed',
            response=response,
        )


class ReprocessHandler:
    """
    Handler for document re-process events received via SQS.
    Implements the MessageHandlerProtocol.
    """

    def __init__(self):
        """Initialize the reprocess handler with service clients."""
        self.worker_client = WorkerServiceClient()

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process document re-process event.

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
            # Extract data from message body
            message_data = message_body.get('data', message_body)
            reprocess_message = ReprocessDocumentMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_reprocess_message', error=str(e))
            msg = f'Invalid reprocess message: {e!s}'
            raise ValueError(msg) from e

        logger.info(
            'processing_reprocess_request',
            document_id=reprocess_message.document_id,
            document_key=reprocess_message.document_key,
            parent_job_id=reprocess_message.parent_job_id,
            child_job_id=reprocess_message.child_job_id,
        )

        try:
            # Prepare the request payload for worker service
            payload = {
                'document_key': reprocess_message.document_key,
                'document_url': reprocess_message.document_url,
                'processing_options': {},
                'parent_job_id': reprocess_message.parent_job_id,
                'child_job_id': reprocess_message.child_job_id,
                'document_id': reprocess_message.document_id,
                'organization_id': reprocess_message.organization_id,
                'filename': reprocess_message.filename,
            }

            # Send POST request to worker service /document endpoint for Docling processing
            response = await self.worker_client.post(
                '/api/v1/tasks/document', data=payload
            )

            _validate_worker_response(response)

            logger.info(
                'reprocess_request_sent_to_worker',
                document_id=reprocess_message.document_id,
                response=response,
            )

            # Return success
            return ProcessingResult(
                success=True,
                message_type='reprocess_document',
                details={
                    'document_id': reprocess_message.document_id,
                    'document_key': reprocess_message.document_key,
                    'worker_response': response,
                },
            )

        except WorkerServiceError as e:
            # Worker service error - may be retryable
            logger.exception(
                'reprocess_worker_service_error',
                document_id=reprocess_message.document_id,
                error=str(e),
            )
            raise

        except Exception as e:
            # Unknown error - retry
            logger.exception(
                'reprocess_handler_error',
                document_id=reprocess_message.document_id,
                error=str(e),
            )
            # Re-raise to trigger retry
            raise
