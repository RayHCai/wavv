"""
Handler for document re-embed events received via SQS.
"""

from __future__ import annotations

from typing import Any

import structlog

from app.core.exceptions import WorkerServiceError
from app.handlers.protocol import ProcessingResult
from app.schemas.reembed import ReembedDocumentMessage
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


def _validate_worker_response(response: dict[str, Any]) -> None:
    """Validate worker service response and raise if failed."""
    if not response.get('success', False):
        raise WorkerServiceError(
            message='Worker service embedding request failed',
            response=response,
        )


class ReembedHandler:
    """
    Handler for document re-embed events received via SQS.
    Implements the MessageHandlerProtocol.
    """

    def __init__(self):
        """Initialize the reembed handler with service clients."""
        self.worker_client = WorkerServiceClient()

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process document re-embed event.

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
            reembed_message = ReembedDocumentMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_reembed_message', error=str(e))
            msg = f'Invalid reembed message: {e!s}'
            raise ValueError(msg) from e

        logger.info(
            'processing_reembed_request',
            document_id=reembed_message.document_id,
            document_key=reembed_message.document_key,
            sharepoint_site_id=reembed_message.sharepoint_site_id,
            parent_job_id=reembed_message.parent_job_id,
            child_job_id=reembed_message.child_job_id,
        )

        try:
            # Prepare the request payload for worker service
            payload = {
                'document_id': reembed_message.document_id,
                'document_key': reembed_message.document_key,
                'document_url': reembed_message.document_url,
                'sharepoint_site_id': reembed_message.sharepoint_site_id,
                'parent_job_id': reembed_message.parent_job_id,
                'child_job_id': reembed_message.child_job_id,
                'organization_id': reembed_message.organization_id,
                'filename': reembed_message.filename,
                'resume': reembed_message.resume,
            }

            # Send POST request to worker service /document-embed endpoint
            response = await self.worker_client.post(
                '/api/v1/tasks/document-embed', data=payload
            )

            _validate_worker_response(response)

            logger.info(
                'reembed_request_sent_to_worker',
                document_id=reembed_message.document_id,
                response=response,
            )

            # Return success
            return ProcessingResult(
                success=True,
                message_type='reembed_document',
                details={
                    'document_id': reembed_message.document_id,
                    'document_key': reembed_message.document_key,
                    'sharepoint_site_id': reembed_message.sharepoint_site_id,
                    'worker_response': response,
                },
            )

        except WorkerServiceError as e:
            # Worker service error - may be retryable
            logger.exception(
                'reembed_worker_service_error',
                document_id=reembed_message.document_id,
                error=str(e),
            )
            raise

        except Exception as e:
            # Unknown error - retry
            logger.exception(
                'reembed_handler_error',
                document_id=reembed_message.document_id,
                error=str(e),
            )
            # Re-raise to trigger retry
            raise
