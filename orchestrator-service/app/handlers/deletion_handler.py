"""
Handler for document deletion events received via SQS.
"""

from __future__ import annotations

from typing import Any

import structlog

from app.handlers.protocol import ProcessingResult
from app.schemas.deletion import DeleteDocumentMessage
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


class DeletionHandler:
    """
    Handler for document deletion events received via SQS.
    Implements the MessageHandlerProtocol.
    """

    def __init__(self):
        """Initialize the deletion handler with service clients."""
        self.worker_client = WorkerServiceClient()
        self.core_api_client = CoreAPIClient()

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process document deletion event.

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
            deletion_message = DeleteDocumentMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_deletion_message', error=str(e))
            msg = f'Invalid deletion message: {e!s}'
            raise ValueError(msg) from e

        logger.info(
            'processing_deletion_request',
            document_id=deletion_message.document_id,
            organization_id=deletion_message.organization_id,
            has_s3_key=deletion_message.s3_key is not None,
            has_ocr_s3_key=deletion_message.ocr_s3_key is not None,
        )

        # Step 1: Delete vectors from Weaviate via worker service
        vector_deletion_success = False
        try:
            # Call worker service to delete document vectors
            response = await self.worker_client.delete(
                f'/api/v1/documents/{deletion_message.document_id}/vectors'
            )

            vector_deletion_success = response.get('success', False)

            logger.info(
                'vectors_deleted_from_weaviate',
                document_id=deletion_message.document_id,
                chunks_deleted=response.get('chunks_deleted', 0),
                success=vector_deletion_success,
            )
        except Exception as e:
            # Log error but don't fail - orphaned vectors are acceptable
            logger.warning(
                'vector_deletion_failed',
                document_id=deletion_message.document_id,
                error=str(e),
                note='Continuing with document deletion despite vector cleanup failure',
            )

        # Step 2: Mark document as DELETED in Core API
        try:
            # Call Core API to update document status to DELETED
            response = await self.core_api_client.post(
                f'/api/v1/document/{deletion_message.document_id}/mark-deleted',
                data={},
            )

            logger.info(
                'document_marked_as_deleted',
                document_id=deletion_message.document_id,
                response=response,
            )

            # Return success
            return ProcessingResult(
                success=True,
                message_type='delete_document',
                details={
                    'document_id': deletion_message.document_id,
                    'organization_id': deletion_message.organization_id,
                    'vectors_deleted': vector_deletion_success,
                    'core_api_response': response,
                },
            )

        except Exception as e:
            # Core API error - this is critical, retry
            logger.exception(
                'core_api_mark_deleted_failed',
                document_id=deletion_message.document_id,
                error=str(e),
            )
            # Re-raise to trigger SQS retry
            raise
