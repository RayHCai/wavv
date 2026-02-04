import asyncio
from typing import Any, Dict, Optional

import structlog
from cachetools import TTLCache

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

        # Cache for parent job lookups (TTL: 5 minutes, max 100 entries)
        # Same SharePoint site = same parent job, so we can cache these
        self._parent_job_cache: TTLCache = TTLCache(maxsize=100, ttl=300)

        # Cache for active job checks (TTL: 30 seconds, max 500 entries)
        # Prevents duplicate processing within a short window
        self._active_job_cache: TTLCache = TTLCache(maxsize=500, ttl=30)

        # Semaphore to limit concurrent Core API requests (max 10 concurrent)
        # Prevents overwhelming Core API with burst requests
        self._core_api_semaphore = asyncio.Semaphore(10)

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
        self, bucket: str, key: str, size: Optional[int], _event: EventBridgeS3Detail
    ) -> Dict[str, Any]:
        """
        Handle S3 ObjectCreated event.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes (may be None for some events)
            _event: Full EventBridge S3 event detail

        Returns:
            Processing result dictionary
        """
        # Default to 0 if size is None
        size = size or 0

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

        # Get core API response based on file source type
        core_api_response = await self._get_core_api_response(key, file_source)

        # Handle unknown source or already processed documents
        already_processed_result = self._check_already_processed(
            core_api_response, bucket, key, size, file_source
        )
        if already_processed_result:
            return already_processed_result

        # Extract data from core API response
        response_data = core_api_response.get('data', {})
        s3_url = response_data.get('signedS3Url')
        document_id = response_data.get('documentId')
        organization_id = response_data.get('organizationId')

        # Check for existing active jobs to prevent duplicate processing
        if document_id and await self._check_for_active_job(document_id):
            logger.info(
                'skipping_duplicate_processing',
                document_id=document_id,
                key=key,
                source=file_source['type'],
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': file_source['type'],
                'message': 'Active job already exists for this document, skipping',
                'skipped_duplicate': True,
            }

        # Create child job if possible
        job_result = await self._create_processing_child_job(
            document_id, organization_id, key
        )

        # Check if job already existed - if so, skip worker submission
        if job_result and job_result.get('was_existing'):
            logger.info(
                'skipping_worker_submission_job_exists',
                document_id=document_id,
                job_id=job_result.get('job_id'),
                key=key,
                source=file_source['type'],
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': file_source['type'],
                'message': 'Job already exists, skipping worker submission',
                'skipped_existing_job': True,
            }

        child_job_id = job_result.get('job_id') if job_result else None

        # Send document to worker API to process
        return await self._submit_to_worker(
            s3_url, key, file_source, document_id, child_job_id, bucket, size
        )

    async def _get_core_api_response(
        self, key: str, file_source: Dict[str, Any]
    ) -> Dict[str, Any]:
        """
        Get appropriate Core API response based on file source type.
        Uses request throttling to prevent overwhelming Core API.

        Args:
            key: S3 object key
            file_source: File source information

        Returns:
            Core API response dictionary

        Raises:
            CoreAPIError: If API call fails
        """
        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            if file_source['type'] == 'user_upload':
                core_api_response = await self.core_api_client.post(
                    endpoint='/api/v1/documents/process',
                    data={
                        'key': key,
                        'source': file_source['type'],
                        'user_id': file_source.get('user_id'),
                    },
                )
            elif file_source['type'] == 'sharepoint':
                core_api_response = await self.core_api_client.post(
                    endpoint='/api/v1/documents/download-url',
                    data={
                        's3Key': key,
                        'expiresIn': 3600,
                    },
                )
            else:
                # Return empty response for unknown types
                return {}

            if not core_api_response.get('success', False):
                raise CoreAPIError(
                    message='Core API processing failed',
                    response=core_api_response,
                )

            return core_api_response

    def _check_already_processed(
        self,
        core_api_response: Dict[str, Any],
        bucket: str,
        key: str,
        size: int,
        file_source: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        Check if document is already processed or has unknown source.

        Args:
            core_api_response: Response from Core API
            bucket: S3 bucket name
            key: S3 object key
            size: Object size
            file_source: File source information

        Returns:
            Result dictionary if document is already processed or unknown, None otherwise
        """
        # Handle unknown source type
        if file_source['type'] not in {'user_upload', 'sharepoint'}:
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': file_source['type'],
                'message': 'Object has unknown source type',
            }

        # Check if document is already processed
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

        return None

    async def _create_processing_child_job(
        self, document_id: Optional[str], organization_id: Optional[str], key: str
    ) -> Optional[dict]:
        """
        Create child job for document processing if possible.

        Args:
            document_id: Document ID
            organization_id: Organization ID
            key: S3 object key

        Returns:
            Dictionary with 'job_id' and 'was_existing' keys if successful, None otherwise
        """
        if not document_id:
            return None

        parent_job_id = await self._get_parent_job_by_document_id(document_id)
        if not (parent_job_id and organization_id):
            return None

        try:
            filename = key.split('/')[-1]
            child_job = await self._create_child_job_for_processing(
                parent_job_id=parent_job_id,
                document_id=document_id,
                filename=filename,
                organization_id=organization_id,
            )
            if child_job.get('success'):
                job_data = child_job.get('data', {})
                child_job_id = job_data.get('id')
                was_existing = job_data.get('wasExisting', False)

                if was_existing:
                    logger.info(
                        'child_job_already_exists_for_processing',
                        child_job_id=child_job_id,
                        document_id=document_id,
                    )
                else:
                    logger.info(
                        'child_job_created_for_processing',
                        child_job_id=child_job_id,
                        document_id=document_id,
                    )

                return {
                    'job_id': child_job_id,
                    'was_existing': was_existing,
                }
        except Exception as e:
            logger.exception(
                'child_job_creation_failed',
                document_id=document_id,
                parent_job_id=parent_job_id,
                error=str(e),
            )
            # Continue processing even if job creation fails

        return None

    async def _submit_to_worker(
        self,
        s3_url: str,
        key: str,
        file_source: Dict[str, Any],
        document_id: Optional[str],
        child_job_id: Optional[str],
        bucket: str,
        size: int,
    ) -> Dict[str, Any]:
        """
        Submit document to worker service for processing.

        Args:
            s3_url: Pre-signed S3 URL
            key: S3 object key
            file_source: File source information
            document_id: Document ID
            child_job_id: Child job ID
            bucket: S3 bucket name
            size: Object size

        Returns:
            Processing result dictionary

        Raises:
            WorkerServiceError: If worker service call fails
        """
        parent_job_id = None
        if document_id:
            parent_job_id = await self._get_parent_job_by_document_id(document_id)

        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document',
            data={
                'document_url': s3_url,
                'document_key': key,
                'source': file_source['type'],
                'parent_job_id': parent_job_id,
                'child_job_id': child_job_id,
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

    async def _check_for_active_job(self, document_id: str) -> bool:
        """
        Check if there's an active (PENDING or IN_PROGRESS) job for this document.
        Uses caching and request throttling to prevent overwhelming Core API.

        Args:
            document_id: Document ID to check

        Returns:
            True if an active job exists, False otherwise
        """
        # Check cache first
        cache_key = f'active_job:{document_id}'
        if cache_key in self._active_job_cache:
            cached_result = self._active_job_cache[cache_key]
            logger.debug(
                'active_job_check_from_cache',
                document_id=document_id,
                has_active_job=cached_result,
            )
            return cached_result

        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=f'/api/v1/jobs/by-document/{document_id}/has-active'
                )
            except Exception as e:
                logger.exception(
                    'failed_to_check_active_jobs',
                    document_id=document_id,
                    error=str(e),
                )
                # On error, return True to skip processing (safer - prevents duplicates)
                # Cache the error result with a shorter TTL by not caching it
                return True

            if response.get('success') and response.get('data'):
                has_active_job = response['data'].get('hasActiveJob', False)

                # Cache the result for future requests
                self._active_job_cache[cache_key] = has_active_job

                if has_active_job:
                    logger.info(
                        'active_job_exists_skipping',
                        document_id=document_id,
                    )
                else:
                    logger.debug(
                        'no_active_job_found',
                        document_id=document_id,
                    )

                return has_active_job

            # If response is not successful, default to False
            logger.warning(
                'active_job_check_unsuccessful',
                document_id=document_id,
                response=response,
            )
            return False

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

        # Request OCR download URL from Core API (with request throttling)
        async with self._core_api_semaphore:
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
        organization_id = response_data.get('organizationId')

        logger.info(
            'ocr_download_url_obtained',
            document_id=document_id,
            key=key,
        )

        # Check for existing active jobs to prevent duplicate embedding
        if document_id and await self._check_for_active_job(document_id):
            logger.info(
                'skipping_duplicate_embedding',
                document_id=document_id,
                key=key,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'document_id': document_id,
                'source': 'processed_folder',
                'message': 'Active job already exists for this document, skipping embedding',
                'skipped_duplicate': True,
            }

        # Extract filename from S3 key
        filename = key.split('/')[-1]

        # Retrieve parent job and create child job for embedding
        parent_job_id = None
        child_job_id = None
        job_was_existing = False
        if sharepoint_site_id:
            parent_job_id = await self._get_parent_job_by_sharepoint_site_id(
                sharepoint_site_id
            )

            if parent_job_id and document_id and organization_id:
                try:
                    child_job = await self._create_child_job_for_embedding(
                        parent_job_id=parent_job_id,
                        document_id=document_id,
                        filename=filename,
                        organization_id=organization_id,
                    )
                    if child_job.get('success'):
                        job_data = child_job.get('data', {})
                        child_job_id = job_data.get('id')
                        job_was_existing = job_data.get('wasExisting', False)

                        if job_was_existing:
                            logger.info(
                                'child_job_already_exists_for_embedding',
                                child_job_id=child_job_id,
                                document_id=document_id,
                            )
                        else:
                            logger.info(
                                'child_job_created_for_embedding',
                                child_job_id=child_job_id,
                                document_id=document_id,
                            )
                except Exception as e:
                    logger.exception(
                        'child_job_creation_failed_for_embedding',
                        document_id=document_id,
                        parent_job_id=parent_job_id,
                        error=str(e),
                    )
                    # Continue processing even if job creation fails

        # If job already existed, skip worker submission
        if job_was_existing:
            logger.info(
                'skipping_worker_submission_embedding_job_exists',
                document_id=document_id,
                child_job_id=child_job_id,
                key=key,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'document_id': document_id,
                'sharepoint_site_id': sharepoint_site_id,
                'source': 'processed_folder',
                'message': 'Embedding job already exists, skipping worker submission',
                'skipped_existing_job': True,
            }

        # Send document to worker service for embedding
        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document-embed',
            data={
                'document_id': document_id,
                'document_url': signed_url,
                'document_key': key,
                'sharepoint_site_id': sharepoint_site_id,
                'parent_job_id': parent_job_id,
                'child_job_id': child_job_id,
                'organization_id': organization_id,
                'filename': filename,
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

    async def _get_parent_job_by_document_id(self, document_id: str) -> Optional[str]:
        """
        Retrieve parent job ID from Core API using document ID.
        Uses caching and request throttling to prevent overwhelming Core API.

        Args:
            document_id: Document ID

        Returns:
            Parent job ID if found, None otherwise
        """
        # Check cache first
        cache_key = f'document:{document_id}'
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_cache',
                document_id=document_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=f'/api/v1/jobs/parent/document/{document_id}'
                )
                if response.get('success') and response.get('data'):
                    job_id = response['data'].get('id')
                    logger.info(
                        'parent_job_retrieved_by_document',
                        document_id=document_id,
                        parent_job_id=job_id,
                    )

                    # Cache the result for future requests
                    if job_id:
                        self._parent_job_cache[cache_key] = job_id
                        logger.debug(
                            'parent_job_cached',
                            cache_key=cache_key,
                            cache_size=len(self._parent_job_cache),
                        )

                    return job_id
            except Exception as e:
                logger.exception(
                    'failed_to_get_parent_job_by_document',
                    document_id=document_id,
                    error=str(e),
                )
            return None

    async def _get_parent_job_by_sharepoint_site_id(
        self, sharepoint_site_id: str
    ) -> Optional[str]:
        """
        Retrieve parent job ID from Core API using SharePoint site ID.
        Uses caching and request throttling to prevent overwhelming Core API.

        Args:
            sharepoint_site_id: SharePoint site ID

        Returns:
            Parent job ID if found, None otherwise
        """
        # Check cache first
        cache_key = f'sharepoint:{sharepoint_site_id}'
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_cache',
                sharepoint_site_id=sharepoint_site_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=f'/api/v1/jobs/parent/sharepoint/{sharepoint_site_id}'
                )
                if response.get('success') and response.get('data'):
                    job_id = response['data'].get('id')
                    logger.info(
                        'parent_job_retrieved_by_sharepoint_site',
                        sharepoint_site_id=sharepoint_site_id,
                        parent_job_id=job_id,
                    )

                    # Cache the result for future requests
                    if job_id:
                        self._parent_job_cache[cache_key] = job_id
                        logger.debug(
                            'parent_job_cached',
                            cache_key=cache_key,
                            cache_size=len(self._parent_job_cache),
                        )

                    return job_id
            except Exception as e:
                logger.exception(
                    'failed_to_get_parent_job_by_sharepoint_site',
                    sharepoint_site_id=sharepoint_site_id,
                    error=str(e),
                )
            return None

    async def _create_child_job_for_processing(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
    ) -> dict:
        """
        Create a child job in Core API for document processing.
        Uses request throttling to prevent overwhelming Core API.

        Args:
            parent_job_id: Parent ServiceJob ID
            document_id: Document ID
            filename: Document filename
            organization_id: Organization ID

        Returns:
            Response from Core API
        """
        payload = {
            'taskName': f'Process: {filename}',
            'description': 'Processing document with OCR extraction',
            'triggeredBy': 'system',
            'organizationId': organization_id,
            'parentId': parent_job_id,
            'documentId': document_id,
        }

        logger.info(
            'creating_child_job_for_processing',
            filename=filename,
            parent_job_id=parent_job_id,
            document_id=document_id,
        )

        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            return await self.core_api_client.post(
                endpoint='/api/v1/jobs',
                data=payload,
            )

    async def _create_child_job_for_embedding(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
    ) -> dict:
        """
        Create a child job in Core API for document embedding.
        Uses request throttling to prevent overwhelming Core API.

        Args:
            parent_job_id: Parent ServiceJob ID
            document_id: Document ID
            filename: Document filename
            organization_id: Organization ID

        Returns:
            Response from Core API
        """
        payload = {
            'taskName': f'Embed: {filename}',
            'description': 'Creating embeddings and storing in vector database',
            'triggeredBy': 'system',
            'organizationId': organization_id,
            'parentId': parent_job_id,
            'documentId': document_id,
        }

        logger.info(
            'creating_child_job_for_embedding',
            filename=filename,
            parent_job_id=parent_job_id,
            document_id=document_id,
        )

        # Use semaphore to limit concurrent requests to Core API
        async with self._core_api_semaphore:
            return await self.core_api_client.post(
                endpoint='/api/v1/jobs',
                data=payload,
            )
