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

    # Constants for S3 path parsing
    MIN_SHAREPOINT_PARTS = 3
    MIN_UPLOAD_PARTS = 3
    MIN_PARTS_FOR_PARENT = 2
    SHAREPOINT_PATH_START = 3
    UPLOAD_FOLDER_INDEX = 2
    UPLOAD_FILENAME_START = 3

    # Constants for file source pattern matching
    MIN_SHAREPOINT_SOURCE_PARTS = 2  # sharepoint/{id}/{path...}
    USER_UPLOAD_PARTS = 2  # users/{userId}/{filename}
    PROCESSED_FILE_PARTS = 3  # processed/{orgId}/{docId}.json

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

        # Check if the file is a processed document
        parts = key.split('/')
        if parts[0] == 'processed':
            return await self._handle_processed_file(bucket, key, size)

        # Differentiate between SharePoint and user uploaded files
        file_source = self._determine_file_source(key)

        logger.info(
            'file_source_determined',
            key=key,
            source=file_source['type'],
            user_id=file_source.get('user_id'),
        )

        if file_source['type'] == 'user_upload':
            # Inform core API that file is successfully uploaded
            core_api_response = await self.core_api_client.post(
                endpoint='/api/v1/documents/process',
                data={
                    'key': key,
                    'source': file_source['type'],
                    'user_id': file_source.get('user_id'),
                },
            )

            if not core_api_response.get('success', False):
                raise CoreAPIError(
                    message='Core API processing failed',
                    response=core_api_response,
                )

            # Check if document is already processed - skip worker submission
            response_data = core_api_response.get('data', {})
            if response_data.get('alreadyProcessed', False):
                logger.info(
                    'document_already_processed_skipping',
                    key=key,
                    document_id=response_data.get('documentId'),
                    status=response_data.get('status'),
                )
                return {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': file_source['type'],
                    'message': 'Document already processed, skipping',
                    'already_processed': True,
                }
        elif file_source['type'] == 'sharepoint':
            # Request pre-signed S3 URL from Core API for SharePoint files
            core_api_response = await self.core_api_client.post(
                endpoint='/api/v1/documents/download-url',
                data={
                    's3Key': key,
                    'expiresIn': 3600,
                },
            )

            if not core_api_response.get('success', False):
                raise CoreAPIError(
                    message='Core API processing failed',
                    response=core_api_response,
                )

            # Check if document is already processed - skip worker submission
            response_data = core_api_response.get('data', {})
            if response_data.get('alreadyProcessed', False):
                logger.info(
                    'document_already_processed_skipping',
                    key=key,
                    document_id=response_data.get('documentId'),
                    status=response_data.get('status'),
                )
                return {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': file_source['type'],
                    'message': 'Document already processed, skipping',
                    'already_processed': True,
                }
        else:
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': file_source['type'],
                'message': 'Object has unknown source type',
            }

        s3_url = core_api_response.get('data').get('signedS3Url')

        # Send document to worker API to process
        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document',
            data={
                'document_url': s3_url,
                'document_key': key,
                'source': file_source['type'],
            },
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
            'source': file_source['type'],
            'message': 'Object created event processed successfully',
        }

    def _get_parent_folder_name(self, key: str) -> str:
        """
        Extract the direct parent folder name from the S3 key.

        Args:
            key: S3 object key (e.g., "users/123/PROCESSED/file.txt")

        Returns:
            Parent folder name (e.g., "PROCESSED"), or empty string if no parent
        """
        parts = key.split('/')
        # If there are at least MIN_PARTS_FOR_PARENT parts (parent folder and filename)
        if len(parts) >= self.MIN_PARTS_FOR_PARENT:
            return parts[-2]
        return ''

    async def _handle_processed_file(
        self, bucket: str, key: str, size: int
    ) -> Dict[str, Any]:
        """
        Handle files that are in a PROCESSED folder.
        This is a separate logic branch for processed files.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes

        Returns:
            Processing result dictionary
        """
        logger.info(
            'processing_file_in_processed_folder',
            bucket=bucket,
            key=key,
            size=size,
        )

        # Request OCR download URL from Core API
        core_api_response = await self.core_api_client.post(
            endpoint='/api/v1/documents/ocr-download-url',
            data={'s3Key': key},
        )

        if not core_api_response.get('success', False):
            raise CoreAPIError(
                message='Core API OCR download URL request failed',
                response=core_api_response,
            )

        response_data = core_api_response.get('data', {})
        signed_url = response_data.get('signedS3Url')
        document_id = response_data.get('documentId')
        sharepoint_site_id = response_data.get('sharepointSiteId')

        logger.info(
            'ocr_download_url_obtained',
            document_id=document_id,
            key=key,
        )

        # Send document to worker service for embedding
        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document-embed',
            data={
                'document_id': document_id,
                'document_url': signed_url,
                'document_key': key,
                'sharepoint_site_id': sharepoint_site_id,
            },
        )

        if not worker_response.get('success', False):
            raise WorkerServiceError(
                message='Worker service embedding request failed',
                response=worker_response,
            )

        logger.info(
            'processed_file_sent_for_embedding',
            document_id=document_id,
            key=key,
        )

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'document_id': document_id,
            'sharepoint_site_id': sharepoint_site_id,
            'source': 'processed_folder',
            'message': 'Processed file sent for embedding',
        }

    def _determine_file_source(self, key: str) -> Dict[str, Any]:
        """
        Determine the source of the file based on S3 key pattern.

        New patterns:
        - SharePoint files: sharepoint/{selectedSharePointSiteId}/{path}
        - User uploads: users/{userId}/{uuid}-{filename}
        - Processed files: processed/{orgId}/{docId}.json

        Args:
            key: S3 object key

        Returns:
            Dictionary containing file source information
        """
        parts = key.split('/')

        # SharePoint files: sharepoint/{selectedSharePointSiteId}/{path}
        if parts[0] == 'sharepoint' and len(parts) >= self.MIN_SHAREPOINT_SOURCE_PARTS:
            selected_sharepoint_site_id = parts[1]  # Database UUID
            file_path = '/'.join(parts[2:])
            return {
                'type': 'sharepoint',
                'selected_sharepoint_site_id': selected_sharepoint_site_id,
                'file_path': file_path,
            }

        # User uploads: users/{userId}/{uuid}-{filename}
        if parts[0] == 'users' and len(parts) == self.USER_UPLOAD_PARTS:
            user_id = parts[1]
            filename = parts[-1]
            return {
                'type': 'user_upload',
                'user_id': user_id,
                'filename': filename,
            }

        # Processed files: processed/{orgId}/{docId}.json
        if parts[0] == 'processed' and len(parts) == self.PROCESSED_FILE_PARTS:
            org_id = parts[1]
            doc_id = parts[2].replace('.json', '')
            return {
                'type': 'processed',
                'org_id': org_id,
                'document_id': doc_id,
            }

        # Unknown pattern
        logger.warning('unknown_file_source_pattern', key=key)
        return {
            'type': 'unknown',
            'key': key,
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
