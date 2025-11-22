"""
SQS consumer service for receiving and processing EventBridge messages.
Handles S3 events sent via EventBridge to SQS.
"""
import asyncio
import json
from typing import Any, Dict, List

import aioboto3
import structlog

from app.core.config import settings
from app.schemas.message import EventBridgeEvent

logger = structlog.get_logger()


class SQSConsumer:
    """Consumer for AWS SQS messages containing EventBridge events with S3 payloads."""

    def __init__(self, message_handler):
        """
        Initialize SQS consumer.

        Args:
            message_handler: Handler instance for processing messages
        """
        self.queue_url = settings.SQS_QUEUE_URL
        self.max_messages = settings.SQS_MAX_MESSAGES
        self.wait_time = settings.SQS_WAIT_TIME_SECONDS
        self.visibility_timeout = settings.SQS_VISIBILITY_TIMEOUT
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
                logger.exception('sqs_receive_error', error=str(e))
                return []
            else:
                if messages:
                    logger.info('sqs_messages_received', count=len(messages))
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
                logger.exception('sqs_delete_error', error=str(e))
                return False
            else:
                logger.info('sqs_message_deleted')
                return True

    async def process_message(self, message: Dict[str, Any]) -> bool:
        """
        Process a single SQS message.

        Args:
            message: SQS message dictionary

        Returns:
            True if processing was successful
        """
        receipt_handle = message.get('ReceiptHandle')
        message_id = message.get('MessageId')

        try:
            # Parse message body
            body = json.loads(message.get('Body', '{}'))

            logger.info(
                'processing_sqs_message',
                message_id=message_id,
            )

            # Parse EventBridge event wrapping S3 event
            # All messages must come from S3 -> EventBridge -> SQS
            eventbridge_event = EventBridgeEvent(**body)

            logger.info(
                'eventbridge_event_received',
                detail_type=eventbridge_event.detail_type,
                source=eventbridge_event.source,
                event_id=eventbridge_event.id,
            )

            # Extract S3 event from EventBridge detail
            s3_event = eventbridge_event.detail

            # Process S3 event through handler
            result = await self.message_handler.handle_s3_event(
                s3_event, eventbridge_event.detail_type
            )

        except json.JSONDecodeError as e:
            logger.exception(
                'invalid_message_format',
                message_id=message_id,
                error=str(e),
            )
            # Delete malformed messages
            await self.delete_message(receipt_handle)
            return False

        except ValueError as e:
            # Pydantic validation error - invalid EventBridge event structure
            logger.exception(
                'invalid_eventbridge_event',
                message_id=message_id,
                error=str(e),
            )
            # Delete invalid messages to prevent reprocessing
            await self.delete_message(receipt_handle)
            return False

        except Exception as e:
            logger.exception(
                'message_processing_error',
                message_id=message_id,
                error=str(e),
            )
            return False
        else:
            if result.success:
                # Delete message from queue on success
                await self.delete_message(receipt_handle)
                logger.info(
                    'message_processed_successfully',
                    message_id=message_id,
                    event_name=result.event_name,
                    bucket=result.bucket,
                    key=result.key,
                )
                return True

            logger.error(
                'message_processing_failed',
                message_id=message_id,
                event_name=result.event_name,
                error=result.error,
            )
            return False

    async def start_polling(self):
        """
        Start polling for SQS messages.
        Runs continuously until stopped.
        """
        if not settings.SQS_POLLING_ENABLED:
            logger.info('sqs_polling_disabled')
            return

        if not self.queue_url:
            logger.error('sqs_queue_url_not_configured')
            return

        self.is_running = True
        logger.info('sqs_polling_started', queue_url=self.queue_url)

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
                logger.exception('polling_error', error=str(e))
                await asyncio.sleep(5)  # Wait before retrying

    async def stop_polling(self):
        """Stop polling for messages."""
        logger.info('sqs_polling_stopping')
        self.is_running = False
