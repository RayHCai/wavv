"""
S3 event handler for processing EventBridge S3 events from SQS.
Extracts S3 event handling logic to work with the generic SQSConsumer.
"""
from typing import Any, Dict

import structlog

from app.core.exceptions import CoreAPIError, WorkerServiceError
from app.handlers.protocol import ProcessingResult
from app.schemas.message import EventBridgeEvent, EventBridgeS3Detail
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


class S3EventHandler:
    """
    Handler for S3 events received via EventBridge -> SQS.
    Implements the MessageHandlerProtocol.
    """

    def __init__(self):
        self.core_api_client = CoreAPIClient()
        self.worker_service_client = WorkerServiceClient()

    async def handle_message(self, message_body: Dict[str, Any]) -> ProcessingResult:
        """
        Process EventBridge message containing S3 event.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure

        Raises:
            ValueError: For invalid EventBridge event schema
        """
        # Parse EventBridge event wrapping S3 event
        eventbridge_event = EventBridgeEvent(**message_body)

        logger.info(
            'eventbridge_event_received',
            detail_type=eventbridge_event.detail_type,
            source=eventbridge_event.source,
            event_id=eventbridge_event.id,
        )

        # Extract S3 event from EventBridge detail
        s3_event = eventbridge_event.detail

        # Process S3 event
        return await self._handle_s3_event(s3_event, eventbridge_event.detail_type)

    async def _handle_s3_event(
        self, event: EventBridgeS3Detail, detail_type: str
    ) -> ProcessingResult:
        """
        Process S3 event extracted from EventBridge message.

        Args:
            event: Parsed EventBridge S3 detail
            detail_type: EventBridge detail-type (e.g., "Object Created")

        Returns:
            ProcessingResult
        """
        # Extract event information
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
                return ProcessingResult(
                    success=False,
                    message_type='s3_event',
                    error=f'Unsupported event type: {event_name}',
                    details={'bucket': bucket_name, 'key': object_key},
                )

            return ProcessingResult(
                success=True,
                message_type='s3_event',
                details={
                    'event_name': event_name,
                    'bucket': bucket_name,
                    'key': object_key,
                    'result': result,
                },
            )

        except Exception as e:
            logger.exception(
                's3_event_handling_error',
                event_name=event_name,
                bucket=bucket_name,
                key=object_key,
                error=str(e),
            )
            return ProcessingResult(
                success=False,
                message_type='s3_event',
                error=str(e),
                details={'bucket': bucket_name, 'key': object_key},
            )

    async def _handle_object_created(
        self, bucket: str, key: str, size: int, _event: EventBridgeS3Detail
    ) -> Dict[str, Any]:
        """
        Handle S3 ObjectCreated event.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes
            _event: Full EventBridge S3 event detail

        Returns:
            Processing result dictionary
        """
        logger.info(
            'processing_object_created',
            bucket=bucket,
            key=key,
            size=size,
        )

        return None

        # Inform core API that file is successfully uploaded
        core_api_response = await self.core_api_client.post(
            endpoint='/api/v1/documents/process', data={'key': key}
        )

        if not core_api_response.get('success', False):
            raise CoreAPIError(
                message='Core API processing failed',
                response=core_api_response,
            )

        s3_url = core_api_response.get('data').get('signedS3Url')

        # Send document to worker API to process
        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document',
            data={'document_url': s3_url, 'document_key': key},
        )

        if not worker_response.get('success', False):
            raise WorkerServiceError(
                message='Worker service processing failed',
                response=worker_response,
            )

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
        Handle S3 ObjectRemoved event.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            _event: Full EventBridge S3 event detail

        Returns:
            Processing result dictionary
        """
        logger.info(
            'processing_object_removed',
            bucket=bucket,
            key=key,
        )

        # TODO: Implement your business logic here
        # Examples:
        # - Notify other services about the deletion
        # - Archive information
        # - Trigger cleanup workflows

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'message': 'Object removed event processed successfully',
        }
