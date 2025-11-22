"""
Message handler service for processing S3 events from EventBridge via SQS.
All S3 events are received through the S3 -> EventBridge -> SQS flow.
"""
from typing import Any, Dict

import structlog

from app.schemas.message import EventBridgeS3Detail, S3ProcessingResult
from app.services.api_one_client import APIOneClient
from app.services.api_two_client import APITwoClient

logger = structlog.get_logger()


class MessageHandler:
    """Handler for processing S3 events received via EventBridge from SQS."""

    def __init__(self):
        """Initialize message handler with API clients."""
        self.api_one_client = APIOneClient()
        self.api_two_client = APITwoClient()

    async def handle_s3_event(
        self, event: EventBridgeS3Detail, detail_type: str
    ) -> S3ProcessingResult:
        """
        Process S3 event extracted from EventBridge message.

        Args:
            event: Parsed EventBridge S3 detail (from EventBridge detail field)
            detail_type: The EventBridge detail-type (e.g., "Object Created", "Object Deleted")

        Returns:
            Processing result
        """
        # Extract event information directly from EventBridge structure
        bucket_name = event.bucket.name
        object_key = event.object.key
        object_size = event.object.size
        reason = event.reason  # e.g., "PutObject", "CopyObject", "DeleteObject"

        # Map EventBridge detail-type and reason to S3 event name format
        if detail_type == 'Object Created':
            event_name = f'ObjectCreated:{reason}'
        elif detail_type in {'Object Deleted', 'Object Removed'}:
            event_name = f'ObjectRemoved:{reason}'
        else:
            event_name = f'{detail_type}:{reason}'

        logger.info(
            'handling_s3_event',
            event_name=event_name,
            bucket=bucket_name,
            key=object_key,
            size=object_size,
        )

        try:
            # Route based on event type
            if event_name.startswith('ObjectCreated:'):
                result = await self._handle_object_created(
                    bucket_name, object_key, object_size, event
                )
            elif event_name.startswith('ObjectRemoved:'):
                result = await self._handle_object_removed(
                    bucket_name, object_key, event
                )
            else:
                logger.warning('unknown_s3_event_type', event_name=event_name)
                return S3ProcessingResult(
                    success=False,
                    event_name=event_name,
                    bucket=bucket_name,
                    key=object_key,
                    error=f'Unsupported event type: {event_name}',
                )

            return S3ProcessingResult(
                success=True,
                event_name=event_name,
                bucket=bucket_name,
                key=object_key,
                result=result,
            )

        except Exception as e:
            logger.exception(
                's3_event_handling_error',
                event_name=event_name,
                bucket=bucket_name,
                key=object_key,
                error=str(e),
            )
            return S3ProcessingResult(
                success=False,
                event_name=event_name,
                bucket=bucket_name,
                key=object_key,
                error=str(e),
            )

    async def _handle_object_created(
        self, bucket: str, key: str, size: int, _event: EventBridgeS3Detail
    ) -> Dict[str, Any]:
        """
        Handle S3 ObjectCreated event (e.g., PutObject, CompleteMultipartUpload).

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes
            _event: Full EventBridge S3 event detail (unused but available for future use)

        Returns:
            Processing result
        """
        logger.info(
            'processing_object_created',
            bucket=bucket,
            key=key,
            size=size,
        )

        # TODO: Implement your business logic here
        # Examples:
        # - Download and process the file
        # - Trigger API calls based on file content
        # - Store metadata in a database
        # - Transform the file and upload to another location

        # Example: Call API One with file information
        # response = await self.api_one_client.make_request(
        #     endpoint='/process-file',
        #     method='POST',
        #     data={
        #         'bucket': bucket,
        #         'key': key,
        #         'size': size,
        #         'event_time': record.eventTime,
        #     }
        # )

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'message': 'Object created event processed successfully',
        }

    async def _handle_object_removed(
        self, bucket: str, key: str, _event: EventBridgeS3Detail
    ) -> Dict[str, Any]:
        """
        Handle S3 ObjectRemoved event (e.g., DeleteObject).

        Args:
            bucket: S3 bucket name
            key: S3 object key
            _event: Full EventBridge S3 event detail (unused but available for future use)

        Returns:
            Processing result
        """
        logger.info(
            'processing_object_removed',
            bucket=bucket,
            key=key,
        )

        # TODO: Implement your business logic here
        # Examples:
        # - Clean up related metadata from database
        # - Notify other services
        # - Archive information

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'message': 'Object removed event processed successfully',
        }
