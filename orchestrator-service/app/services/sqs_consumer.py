"""
Generic SQS consumer service for receiving and processing messages.
Can be used with any message handler that implements MessageHandlerProtocol.
"""
import asyncio
import json
from typing import Any, Dict, List, Optional

import aioboto3
import structlog

from app.core.config import settings
from app.handlers.protocol import MessageHandlerProtocol

logger = structlog.get_logger()


class SQSConsumer:
    """Generic consumer for AWS SQS messages with pluggable message handlers."""

    def __init__(
        self,
        queue_url: str,
        message_handler: MessageHandlerProtocol,
        consumer_name: str = 'sqs_consumer',
        max_messages: Optional[int] = None,
        wait_time: Optional[int] = None,
        visibility_timeout: Optional[int] = None,
    ):
        """
        Initialize SQS consumer.

        Args:
            queue_url: URL of the SQS queue to poll
            message_handler: Handler implementing MessageHandlerProtocol
            consumer_name: Name for logging context
            max_messages: Max messages per receive (defaults to settings)
            wait_time: Long polling wait time in seconds (defaults to settings)
            visibility_timeout: Message visibility timeout (defaults to settings)
        """
        self.queue_url = queue_url
        self.consumer_name = consumer_name
        self.max_messages = max_messages or settings.SQS_MAX_MESSAGES
        self.wait_time = wait_time or settings.SQS_WAIT_TIME_SECONDS
        self.visibility_timeout = visibility_timeout or settings.SQS_VISIBILITY_TIMEOUT
        self.message_handler = message_handler
        self.session = None
        self.is_running = False

    async def _get_sqs_client(self):
        """
        Create and return SQS client.

        Returns:
            SQS client
        """
        if not self.session:
            self.session = aioboto3.Session(
                aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
                aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
                region_name=settings.AWS_REGION,
            )
        return self.session.client('sqs')

    async def receive_messages(self) -> List[Dict[str, Any]]:
        """
        Receive messages from SQS queue.

        Returns:
            List of SQS messages
        """
        async with await self._get_sqs_client() as sqs:
            try:
                response = await sqs.receive_message(
                    QueueUrl=self.queue_url,
                    MaxNumberOfMessages=self.max_messages,
                    WaitTimeSeconds=self.wait_time,
                    VisibilityTimeout=self.visibility_timeout,
                    AttributeNames=['All'],
                    MessageAttributeNames=['All'],
                )

                messages = response.get('Messages', [])
            except Exception as e:
                logger.exception(
                    'sqs_receive_error',
                    consumer=self.consumer_name,
                    error=str(e),
                )
                return []
            else:
                if messages:
                    logger.info(
                        'sqs_messages_received',
                        consumer=self.consumer_name,
                        count=len(messages),
                    )
                return messages

    async def delete_message(self, receipt_handle: str) -> bool:
        """
        Delete a message from the queue after successful processing.

        Args:
            receipt_handle: Receipt handle of the message

        Returns:
            True if deletion was successful
        """
        async with await self._get_sqs_client() as sqs:
            try:
                await sqs.delete_message(
                    QueueUrl=self.queue_url, ReceiptHandle=receipt_handle
                )
            except Exception as e:
                logger.exception(
                    'sqs_delete_error',
                    consumer=self.consumer_name,
                    error=str(e),
                )
                return False
            else:
                logger.info('sqs_message_deleted', consumer=self.consumer_name)
                return True

    async def process_message(self, message: Dict[str, Any]) -> bool:
        """
        Process a single SQS message by delegating to the message handler.

        Uses delete-after-success pattern combined with handler-level idempotency
        (Redis-based event deduplication in S3EventHandler) to prevent duplicate
        processing while maintaining retry capability via SQS visibility timeout.

        Args:
            message: SQS message dictionary

        Returns:
            True if processing was successful

        Note:
            The delete-after-success pattern is used (rather than delete-before-process)
            because:
            1. Handler implements Redis-based idempotency (Issue #1 fix)
            2. Allows SQS visibility timeout for transient failures
            3. Handler checks for duplicate events before any side effects
            4. Prevents message loss if handler crashes during processing
        """
        receipt_handle = message.get('ReceiptHandle')
        message_id = message.get('MessageId')

        try:
            # Parse message body
            body = json.loads(message.get('Body', '{}'))

            logger.info(
                'processing_sqs_message',
                consumer=self.consumer_name,
                message_id=message_id,
            )

            # Delegate to handler for message-specific processing
            result = await self.message_handler.handle_message(body)

        except json.JSONDecodeError as e:
            logger.exception(
                'invalid_message_format',
                consumer=self.consumer_name,
                message_id=message_id,
                error=str(e),
            )
            # Delete malformed messages
            await self.delete_message(receipt_handle)
            return False

        except ValueError as e:
            # Pydantic validation error - invalid message structure
            logger.exception(
                'invalid_message_schema',
                consumer=self.consumer_name,
                message_id=message_id,
                error=str(e),
            )
            # Delete invalid messages to prevent reprocessing
            await self.delete_message(receipt_handle)
            return False

        except Exception as e:
            logger.exception(
                'message_processing_error',
                consumer=self.consumer_name,
                message_id=message_id,
                error=str(e),
            )
            # Don't delete - let visibility timeout expire for retry
            return False
        else:
            if result.success:
                # Delete message from queue on success
                await self.delete_message(receipt_handle)
                logger.info(
                    'message_processed_successfully',
                    consumer=self.consumer_name,
                    message_id=message_id,
                    message_type=result.message_type,
                    details=result.details,
                )
                return True

            logger.error(
                'message_processing_failed',
                consumer=self.consumer_name,
                message_id=message_id,
                message_type=result.message_type,
                error=result.error,
            )
            # Don't delete - let visibility timeout expire for retry
            return False

    async def start_polling(self):
        """
        Start polling for SQS messages.
        Runs continuously until stopped.
        """
        if not self.queue_url:
            logger.error(
                's3_event_sqs_queue_url_not_configured',
                consumer=self.consumer_name,
            )
            return

        self.is_running = True
        logger.info(
            'sqs_polling_started',
            consumer=self.consumer_name,
            queue_url=self.queue_url,
        )

        while self.is_running:
            try:
                messages = await self.receive_messages()

                if messages:
                    # Process messages concurrently
                    tasks = [self.process_message(msg) for msg in messages]
                    await asyncio.gather(*tasks, return_exceptions=True)
                else:
                    # No messages, continue polling
                    await asyncio.sleep(1)

            except Exception as e:
                logger.exception(
                    'polling_error',
                    consumer=self.consumer_name,
                    error=str(e),
                )
                await asyncio.sleep(5)  # Wait before retrying

    async def stop_polling(self):
        """Stop polling for messages."""
        logger.info('sqs_polling_stopping', consumer=self.consumer_name)
        self.is_running = False
