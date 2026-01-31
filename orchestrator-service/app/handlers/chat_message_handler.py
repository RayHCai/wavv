from __future__ import annotations

from typing import Any

import structlog

from app.handlers.protocol import ProcessingResult
from app.schemas.chat import ChatMessage
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()

# Constants
MESSAGE_PREVIEW_LENGTH = 50


class ChatMessageHandler:
    """
    Handler for chat message events received via SQS.
    Implements the MessageHandlerProtocol.
    """

    def __init__(self):
        """Initialize the chat message handler with service clients."""
        self.worker_client = WorkerServiceClient()
        self.core_api_client = CoreAPIClient()

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process chat message event.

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
            chat_message = ChatMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_chat_message', error=str(e))
            msg = f'Invalid chat message: {e!s}'
            raise ValueError(msg) from e

        logger.info(
            'processing_chat_message',
            chat_id=chat_message.chat_id,
            user_id=chat_message.user_id,
            site_count=len(chat_message.sharepoint_site_ids),
            message_preview=chat_message.message[:MESSAGE_PREVIEW_LENGTH] + '...'
            if len(chat_message.message) > MESSAGE_PREVIEW_LENGTH
            else chat_message.message,
        )

        try:
            # Send chat message to worker service
            logger.info(
                'sending_chat_message_to_worker',
                chat_id=chat_message.chat_id,
                user_id=chat_message.user_id,
                sharepoint_site_ids=chat_message.sharepoint_site_ids,
                message_length=len(chat_message.message),
                created_at=chat_message.created_at.isoformat(),
            )

            # Prepare the request payload
            payload = {
                'chat_id': chat_message.chat_id,
                'user_id': chat_message.user_id,
                'message': chat_message.message,
                'sharepoint_site_ids': chat_message.sharepoint_site_ids,
                'created_at': chat_message.created_at.isoformat(),
            }

            # Send POST request to worker service /chat endpoint
            response = await self.worker_client.post('/api/v1/tasks/chat', data=payload)

            logger.info(
                'chat_message_sent_to_worker',
                chat_id=chat_message.chat_id,
                user_id=chat_message.user_id,
                response=response,
            )

            # Update chat status to PROCESSING in core API
            status_endpoint = f'/{chat_message.chat_id}/status'
            status_payload = {'status': 'PROCESSING'}

            logger.info(
                'updating_chat_status',
                chat_id=chat_message.chat_id,
                status='PROCESSING',
            )

            status_response = await self.core_api_client.post(
                status_endpoint, data=status_payload
            )

            logger.info(
                'chat_status_updated',
                chat_id=chat_message.chat_id,
                status='PROCESSING',
                response=status_response,
            )

            # Return success
            return ProcessingResult(
                success=True,
                message_type='chat_message',
                details={
                    'chat_id': chat_message.chat_id,
                    'user_id': chat_message.user_id,
                    'site_count': len(chat_message.sharepoint_site_ids),
                    'worker_response': response,
                    'status_response': status_response,
                },
            )

        except Exception as e:
            # Unknown error - retry
            logger.exception(
                'chat_message_handler_error',
                chat_id=chat_message.chat_id,
                user_id=chat_message.user_id,
                error=str(e),
            )
            # Re-raise to trigger retry
            raise
