import asyncio
from typing import Any
from urllib.parse import unquote_plus

import redis.asyncio as redis
import structlog
from cachetools import TTLCache

from app.core.config import settings
from app.core.exceptions import CoreAPIError, WorkerServiceError
from app.handlers.protocol import ProcessingResult
from app.schemas.message import EventBridgeEvent, EventBridgeS3Detail, S3Event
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
    MIN_NON_SHAREPOINT_PARTS = (
        2  # users/{userId}/{filename}, user/{...}, organization/{...}
    )
    PROCESSED_FILE_PARTS = 3  # processed/{orgId}/{docId}.json

    def __init__(self):
        self.core_api_client = CoreAPIClient()
        self.worker_service_client = WorkerServiceClient()

        # Cache for parent job lookups (TTL: 30 seconds, max 100 entries)
        # REDUCED from 5 minutes to prevent staleness
        self._parent_job_cache: TTLCache = TTLCache(maxsize=100, ttl=30)

        # Cache for active job checks (TTL: 30 seconds, max 500 entries)
        # Prevents duplicate processing within a short window
        self._active_job_cache: TTLCache = TTLCache(maxsize=500, ttl=30)

        # Semaphore to limit concurrent Core API requests (max 10 concurrent)
        # Prevents overwhelming Core API with burst requests
        self._core_api_semaphore = asyncio.Semaphore(10)

        # Redis client for distributed event deduplication
        self._redis_client: redis.Redis | None = None
        self._init_redis_client()

    def _init_redis_client(self) -> None:
        """Initialize Redis client for distributed locking and caching."""
        try:
            # Check if Redis URL is configured (preferred)
            redis_url = getattr(settings, 'REDIS_URL', None)
            redis_db = getattr(settings, 'REDIS_DB', 0)

            if redis_url:
                # Use full Redis URL (e.g., redis://user:pass@host:port)
                self._redis_client = redis.Redis.from_url(
                    redis_url,
                    db=redis_db,
                    decode_responses=True,
                    socket_connect_timeout=5,
                )
                logger.info(
                    'redis_client_initialized_from_url',
                    db=redis_db,
                )
            else:
                # Fallback to separate host/port configuration
                redis_host = getattr(settings, 'REDIS_HOST', None)
                redis_port = getattr(settings, 'REDIS_PORT', 6379)

                if redis_host:
                    self._redis_client = redis.Redis(
                        host=redis_host,
                        port=redis_port,
                        db=redis_db,
                        decode_responses=True,
                        socket_connect_timeout=5,
                    )
                    logger.info(
                        'redis_client_initialized',
                        host=redis_host,
                        port=redis_port,
                        db=redis_db,
                    )
                else:
                    logger.warning('redis_not_configured_event_deduplication_disabled')
        except Exception as e:
            logger.exception('redis_initialization_failed', error=str(e))
            self._redis_client = None

    def _generate_event_idempotency_key(
        self, bucket: str, key: str, event: EventBridgeS3Detail
    ) -> str:
        """
        Generate stable idempotency key from S3 event details.

        For processed/ files, uses only bucket+key (ETag-agnostic) so that
        multiple GPU runs writing to the same path only trigger one embed job,
        regardless of whether Docling output is deterministic.

        For all other files, uses version-id if available (for versioned
        buckets), else ETag.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            event: EventBridge S3 event detail

        Returns:
            Idempotency key string
        """
        # For processed files, omit ETag — multiple GPU uploads to the same
        # path are treated as one event (guards against non-deterministic output)
        if key.startswith('processed/'):
            return f's3_event:{bucket}:{key}'

        # Use version-id if available (for versioned buckets), else use ETag
        version_id = event.object.version_id or event.object.e_tag
        return f's3_event:{bucket}:{key}:{version_id}'

    async def _check_event_processed(self, idempotency_key: str) -> bool:
        """
        Check if S3 event was already processed.

        Args:
            idempotency_key: Event idempotency key

        Returns:
            True if event was already processed, False otherwise
        """
        if not self._redis_client:
            return False

        try:
            result = await self._redis_client.get(idempotency_key)
        except Exception as e:
            logger.warning(
                'redis_check_failed',
                idempotency_key=idempotency_key,
                error=str(e),
            )
            return False
        else:
            return result is not None

    async def _mark_event_processing(self, idempotency_key: str) -> bool:
        """
        Mark event as being processed using Redis SET NX (atomic).

        Args:
            idempotency_key: Event idempotency key

        Returns:
            True if successfully marked (no other process is handling it),
            False if another process is already handling it
        """
        if not self._redis_client:
            return True  # No Redis - allow processing

        try:
            # SET NX with 5-minute TTL (atomic operation)
            result = await self._redis_client.set(
                idempotency_key,
                'processing',
                nx=True,  # Only set if not exists
                ex=300,  # 5 minute expiration
            )
            return bool(result)
        except Exception as e:
            logger.exception(
                'redis_mark_failed',
                idempotency_key=idempotency_key,
                error=str(e),
            )
            return True  # Fail open - allow processing

    async def _mark_event_completed(
        self, idempotency_key: str, _result: dict[str, Any]
    ) -> None:
        """
        Mark event as successfully completed.

        Args:
            idempotency_key: Event idempotency key
            result: Processing result
        """
        if not self._redis_client:
            return

        try:
            # Store completion marker with 5-minute TTL
            await self._redis_client.set(idempotency_key, 'completed', ex=300)
        except Exception as e:
            logger.warning(
                'redis_completion_mark_failed',
                idempotency_key=idempotency_key,
                error=str(e),
            )

    async def _clear_event_processing(self, idempotency_key: str) -> None:
        """
        Clear processing marker on failure to allow retry.

        Args:
            idempotency_key: Event idempotency key
        """
        if not self._redis_client:
            return

        try:
            await self._redis_client.delete(idempotency_key)
        except Exception as e:
            logger.warning(
                'redis_clear_failed',
                idempotency_key=idempotency_key,
                error=str(e),
            )

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process EventBridge message containing S3 event.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure

        Raises:
            ValueError: For invalid EventBridge event schema
        """
        # Detect event format: direct S3 notification vs EventBridge-wrapped
        if 'Records' in message_body:
            return await self._handle_direct_s3_notification(message_body)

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

    async def _handle_direct_s3_notification(
        self, message_body: dict[str, Any]
    ) -> ProcessingResult:
        """
        Handle direct S3 event notification (non-EventBridge format).

        Direct S3 notifications have a 'Records' array rather than the EventBridge
        envelope. This occurs when an S3 bucket sends notifications directly to SQS
        (e.g., triggered by SharePoint sync uploads).
        """
        s3_event = S3Event(**message_body)

        if not s3_event.Records:
            return ProcessingResult(
                success=False,
                message_type='s3_event',
                error='Direct S3 notification contained no records',
            )

        # S3 sends one record per message in practice; process the first
        record = s3_event.Records[0]
        event_name = record.event_name  # e.g., "ObjectCreated:Put"

        # S3 direct notifications URL-encode the object key (e.g. %2C for commas,
        # + for spaces). Decode it so it matches the raw key stored in the database
        # by the uploading service.
        record.s3.object.key = unquote_plus(record.s3.object.key)

        logger.info(
            'direct_s3_notification_received',
            event_name=event_name,
            bucket=record.s3.bucket.name,
            key=record.s3.object.key,
        )

        # Map S3 eventName to EventBridge detail-type
        if event_name.startswith('ObjectCreated'):
            detail_type = 'Object Created'
        elif event_name.startswith('ObjectRemoved'):
            detail_type = 'Object Deleted'
        else:
            detail_type = event_name

        reason = event_name.split(':')[1] if ':' in event_name else event_name

        # Build EventBridgeS3Detail from available S3 record fields.
        # request_id / requester / source_ip_address are unused by downstream handlers
        # but are required by the schema; extract what we can from the record.
        request_id = (
            record.response_elements.get('x-amz-request-id', '')
            if record.response_elements
            else ''
        )
        requester = (
            record.user_identity.get('principalId', '') if record.user_identity else ''
        )
        source_ip = (
            record.request_parameters.get('sourceIPAddress', '')
            if record.request_parameters
            else ''
        )

        detail = EventBridgeS3Detail.model_validate(
            {
                'version': '0',
                'bucket': record.s3.bucket,
                'object': record.s3.object,
                'request-id': request_id,
                'requester': requester,
                'source-ip-address': source_ip,
                'reason': reason,
            }
        )

        return await self._handle_s3_event(detail, detail_type)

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

    async def _check_idempotency(
        self, bucket: str, key: str, size: int, idempotency_key: str
    ) -> dict[str, Any] | None:
        """
        Check if event was already processed or is being processed.

        Returns:
            Result dict if event should be skipped, None if processing should continue
        """
        # Check if we've already processed this event
        if await self._check_event_processed(idempotency_key):
            logger.info(
                's3_event_already_processed',
                key=key,
                idempotency_key=idempotency_key,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'message': 'Event already processed (idempotency)',
                'skipped_duplicate_event': True,
            }

        # Mark event as being processed (atomic SET NX operation)
        if not await self._mark_event_processing(idempotency_key):
            logger.info(
                's3_event_already_being_processed',
                key=key,
                idempotency_key=idempotency_key,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'message': 'Event already being processed by another handler',
                'skipped_concurrent_processing': True,
            }

        return None

    async def _handle_object_created(
        self, bucket: str, key: str, size: int | None, _event: EventBridgeS3Detail
    ) -> dict[str, Any]:
        """
        Handle S3 ObjectCreated event with idempotency.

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

        # Generate idempotency key from S3 event details
        idempotency_key = self._generate_event_idempotency_key(bucket, key, _event)

        # Check idempotency
        idempotency_result = await self._check_idempotency(
            bucket, key, size, idempotency_key
        )
        if idempotency_result:
            return idempotency_result

        logger.info(
            'processing_object_created',
            bucket=bucket,
            key=key,
            size=size,
            idempotency_key=idempotency_key,
        )

        try:
            # Check if the file is a processed document
            parts = key.split('/')
            if parts[0] == 'processed':
                result = await self._handle_processed_file(bucket, key, size)
                # Mark as completed on success
                await self._mark_event_completed(idempotency_key, result)
                return result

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
                await self._mark_event_completed(
                    idempotency_key, already_processed_result
                )
                return already_processed_result

            # Extract data from core API response
            response_data = core_api_response.get('data', {})
            s3_url = response_data.get('signedS3Url')
            document_id = response_data.get('documentId')
            organization_id = response_data.get('organizationId')

            # Check for existing active processing jobs to prevent duplicate processing
            # Uses phase-based check (PROCESSING) instead of source-based check
            if document_id and await self._check_for_active_job_phase(
                document_id, 'PROCESSING'
            ):
                logger.info(
                    'skipping_duplicate_processing',
                    document_id=document_id,
                    key=key,
                    source=file_source['type'],
                )
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': file_source['type'],
                    'message': 'Active processing job already exists for this document, skipping',
                    'skipped_duplicate': True,
                }
                await self._mark_event_completed(idempotency_key, skip_result)
                return skip_result

            # Create child job if possible
            job_result = await self._create_processing_child_job(
                document_id, organization_id, key, file_source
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
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': file_source['type'],
                    'message': 'Job already exists, skipping worker submission',
                    'skipped_existing_job': True,
                }
                await self._mark_event_completed(idempotency_key, skip_result)
                return skip_result

            child_job_id = job_result.get('job_id') if job_result else None

            # Send document to worker API to process
            result = await self._submit_to_worker(
                s3_url, key, file_source, document_id, child_job_id, bucket, size
            )
        except Exception as e:
            # Clear processing marker on failure to allow retry
            await self._clear_event_processing(idempotency_key)
            logger.exception(
                's3_event_processing_failed',
                key=key,
                idempotency_key=idempotency_key,
                error=str(e),
            )
            raise
        else:
            # Mark event as successfully completed
            await self._mark_event_completed(idempotency_key, result)
            return result

    async def _get_core_api_response(
        self, key: str, file_source: dict[str, Any]
    ) -> dict[str, Any]:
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
            if file_source['type'] == 'non-sharepoint':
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
        core_api_response: dict[str, Any],
        bucket: str,
        key: str,
        size: int,
        file_source: dict[str, Any],
    ) -> dict[str, Any] | None:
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
        if file_source['type'] not in {'non-sharepoint', 'sharepoint'}:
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
        self,
        document_id: str | None,
        organization_id: str | None,
        key: str,
        _file_source: dict[str, Any] | None = None,
    ) -> dict | None:
        """
        Create child job for document processing if possible.

        Args:
            document_id: Document ID
            organization_id: Organization ID
            key: S3 object key
            _file_source: File source information (unused, kept for signature compatibility)

        Returns:
            Dictionary with 'job_id' and 'was_existing' keys if successful, None otherwise
        """
        if not document_id:
            return None

        parent_job_id = await self._get_parent_job_by_document_id(document_id)
        if not (parent_job_id and organization_id):
            return None

        try:
            filename = key.rsplit('/', maxsplit=1)[-1]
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
        file_source: dict[str, Any],
        document_id: str | None,
        child_job_id: str | None,
        bucket: str,
        size: int,
    ) -> dict[str, Any]:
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

        if not worker_response.get('task_id'):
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

    async def _check_for_active_job_phase(self, document_id: str, phase: str) -> bool:
        """
        Check if there's an active job for a document in a specific phase.
        Uses the phase-specific endpoint to allow different phases to run concurrently.

        Args:
            document_id: Document ID to check
            phase: DocumentStatusPhase (UPLOADING, PROCESSING, EMBEDDING)

        Returns:
            True if an active job exists for this phase, False otherwise
        """
        cache_key = f'active_job:{document_id}:{phase}'

        # Check local cache first
        if cache_key in self._active_job_cache:
            cached_result = self._active_job_cache[cache_key]
            logger.debug(
                'active_job_phase_check_from_cache',
                document_id=document_id,
                phase=phase,
                has_active_job=cached_result,
            )
            return cached_result

        # Query Core API with phase-specific endpoint
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=f'/api/v1/jobs/by-document/{document_id}/has-active-phase/{phase}'
                )
            except Exception as e:
                logger.exception(
                    'failed_to_check_active_jobs_phase',
                    document_id=document_id,
                    phase=phase,
                    error=str(e),
                )
                # On error, return True to skip processing (safer - prevents duplicates)
                return True

            if response.get('success') and response.get('data'):
                has_active_job = response['data'].get('hasActiveJob', False)

                # Cache the result
                self._active_job_cache[cache_key] = has_active_job

                if has_active_job:
                    logger.info(
                        'active_job_exists_for_phase',
                        document_id=document_id,
                        phase=phase,
                    )
                else:
                    logger.debug(
                        'no_active_job_for_phase',
                        document_id=document_id,
                        phase=phase,
                    )

                return has_active_job

            # If response is not successful, default to False
            logger.warning(
                'active_job_phase_check_unsuccessful',
                document_id=document_id,
                phase=phase,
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
    ) -> dict[str, Any]:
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
        original_name = response_data.get('originalName')

        logger.info(
            'ocr_download_url_obtained',
            document_id=document_id,
            key=key,
        )

        # Check for existing active embedding jobs to prevent duplicate embedding
        if document_id and await self._check_for_active_job_phase(
            document_id, 'EMBEDDING'
        ):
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
        filename = key.rsplit('/', maxsplit=1)[-1]

        # Retrieve parent job and create child job for embedding
        parent_job_id = None
        child_job_id = None
        job_was_existing = False

        # Look up parent job: by SharePoint site ID or by document ID
        if sharepoint_site_id:
            parent_job_id = await self._get_parent_job_by_sharepoint_site_id(
                sharepoint_site_id
            )
        elif document_id:
            parent_job_id = await self._get_parent_job_by_document_id(document_id)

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
                'original_filename': original_name,
            },
        )

        if not worker_response.get('task_id'):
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

    def _determine_file_source(self, key: str) -> dict[str, Any]:
        """
        Determine the source of the file based on S3 key pattern.

        New patterns:
        - SharePoint files: sharepoint/{selectedSharePointSiteId}/{path}
        - Non-SharePoint files: users/{userId}/{filename}, user/{...}, organization/{...}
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

        # Non-SharePoint files: users/{userId}/{filename}, user/{...}, organization/{...}
        if (
            parts[0] in {'users', 'user', 'organization'}
            and len(parts) >= self.MIN_NON_SHAREPOINT_PARTS
        ):
            # Extract user_id or organization_id depending on prefix
            entity_id = parts[1]
            filename = parts[-1]
            return {
                'type': 'non-sharepoint',
                'prefix': parts[0],
                'entity_id': entity_id,
                'user_id': entity_id if parts[0] in {'users', 'user'} else None,
                'organization_id': entity_id if parts[0] == 'organization' else None,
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
    ) -> dict[str, Any]:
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

    async def _get_parent_job_by_document_id(self, document_id: str) -> str | None:
        """
        Retrieve parent job ID from Core API using document ID.
        Uses Redis distributed cache with 30-second TTL to prevent staleness.

        Args:
            document_id: Document ID

        Returns:
            Parent job ID if found, None otherwise
        """
        # Check Redis cache first (shared across instances)
        redis_key = f'parent_job:document:{document_id}'
        if self._redis_client:
            try:
                cached_value = await self._redis_client.get(redis_key)
                if cached_value:
                    logger.info(
                        'parent_job_retrieved_from_redis',
                        document_id=document_id,
                        parent_job_id=cached_value,
                    )
                    return cached_value
            except Exception as e:
                logger.warning(
                    'redis_parent_job_check_failed',
                    document_id=document_id,
                    error=str(e),
                )

        # Check local cache
        cache_key = f'document:{document_id}'
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_local_cache',
                document_id=document_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # Fetch from Core API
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

                    # Cache in both local and Redis
                    if job_id:
                        self._parent_job_cache[cache_key] = job_id

                        if self._redis_client:
                            try:
                                await self._redis_client.setex(
                                    redis_key,
                                    30,  # 30 second TTL (reduced from 5 minutes)
                                    job_id,
                                )
                            except Exception as e:
                                logger.warning(
                                    'redis_parent_job_cache_failed', error=str(e)
                                )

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
    ) -> str | None:
        """
        Retrieve parent job ID from Core API using SharePoint site ID.
        Uses Redis distributed cache with 30-second TTL to prevent staleness.

        Args:
            sharepoint_site_id: SharePoint site ID

        Returns:
            Parent job ID if found, None otherwise
        """
        # Check Redis cache first (shared across instances)
        redis_key = f'parent_job:sharepoint:{sharepoint_site_id}'
        if self._redis_client:
            try:
                cached_value = await self._redis_client.get(redis_key)
                if cached_value:
                    logger.info(
                        'parent_job_retrieved_from_redis',
                        sharepoint_site_id=sharepoint_site_id,
                        parent_job_id=cached_value,
                    )
                    return cached_value
            except Exception as e:
                logger.warning(
                    'redis_parent_job_check_failed',
                    sharepoint_site_id=sharepoint_site_id,
                    error=str(e),
                )

        # Check local cache
        cache_key = f'sharepoint:{sharepoint_site_id}'
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_local_cache',
                sharepoint_site_id=sharepoint_site_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # Fetch from Core API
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

                    # Cache in both local and Redis
                    if job_id:
                        self._parent_job_cache[cache_key] = job_id

                        if self._redis_client:
                            try:
                                await self._redis_client.setex(
                                    redis_key,
                                    30,  # 30 second TTL (reduced from 5 minutes)
                                    job_id,
                                )
                            except Exception as e:
                                logger.warning(
                                    'redis_parent_job_cache_failed', error=str(e)
                                )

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
            'jobName': f'Process: {filename}',
            'description': 'Processing document with OCR extraction',
            'triggeredBy': 'system',
            'organizationId': organization_id,
            'parentId': parent_job_id,
            'documentId': document_id,
            'documentStatusPhase': 'PROCESSING',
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
            'jobName': f'Embed: {filename}',
            'description': 'Creating embeddings and storing in vector database',
            'triggeredBy': 'system',
            'organizationId': organization_id,
            'parentId': parent_job_id,
            'documentId': document_id,
            'documentStatusPhase': 'EMBEDDING',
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
