import asyncio
from typing import Any
from urllib.parse import unquote_plus

import httpx
import redis.asyncio as redis
import structlog
from cachetools import TTLCache

from app.core.config import settings
from app.core.constants import HTTP_NOT_FOUND
from app.core.exceptions import CoreAPIError, WorkerServiceError
from app.handlers.handler_utils import is_successful_response
from app.handlers.protocol import ProcessingResult
from app.schemas.message import S3Event, S3ObjectInfo
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


class S3EventHandler:
    """
    Handler for S3 events received via native S3 -> SQS notifications.
    Implements the MessageHandlerProtocol.
    """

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
        self, bucket: str, key: str, s3_object: S3ObjectInfo
    ) -> str:
        """
        Generate stable idempotency key from S3 event details.

        Uses version-id if available (for versioned buckets), else ETag.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            s3_object: S3 object info from the event record

        Returns:
            Idempotency key string
        """
        version_id = s3_object.version_id or s3_object.e_tag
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

    async def _mark_event_completed(self, idempotency_key: str) -> None:
        """
        Mark event as successfully completed.

        Args:
            idempotency_key: Event idempotency key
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
        Process S3 event notification received via SQS.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure
        """
        s3_event = S3Event(**message_body)

        if not s3_event.Records:
            return ProcessingResult(
                success=False,
                message_type='s3_event',
                error='S3 notification contained no records',
            )

        # S3 sends one record per message in practice; process the first
        record = s3_event.Records[0]
        event_name = record.event_name  # e.g., "ObjectCreated:Put"

        # S3 notifications URL-encode the object key (e.g. %2C for commas,
        # + for spaces). Decode it so it matches the raw key stored in the database
        # by the uploading service.
        record.s3.object.key = unquote_plus(record.s3.object.key)

        bucket_name = record.s3.bucket.name
        object_key = record.s3.object.key
        object_size = record.s3.object.size

        logger.info(
            's3_notification_received',
            event_name=event_name,
            bucket=bucket_name,
            key=object_key,
            size=object_size,
        )

        try:
            # Route based on event type
            if event_name.startswith('ObjectCreated:'):
                result = await self._handle_object_created(
                    bucket_name, object_key, object_size, record.s3.object
                )
            elif event_name.startswith('ObjectRemoved:'):
                logger.info(
                    'object_removed_event_ignored',
                    bucket=bucket_name,
                    key=object_key,
                )
                return ProcessingResult(
                    success=True,
                    message_type='s3_event',
                    details={
                        'event_name': event_name,
                        'bucket': bucket_name,
                        'key': object_key,
                        'message': 'Object removed events are not currently processed',
                    },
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
        self, bucket: str, key: str, size: int | None, s3_object: S3ObjectInfo
    ) -> dict[str, Any]:
        """
        Handle S3 ObjectCreated event with idempotency.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes (may be None for some events)
            s3_object: S3 object info from the event record

        Returns:
            Processing result dictionary
        """
        # Default to 0 if size is None
        size = size or 0

        # Generate idempotency key from S3 event details
        idempotency_key = self._generate_event_idempotency_key(bucket, key, s3_object)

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
            # Fetch document from Core API to determine classification
            classification = await self._fetch_and_classify_document(key)
            classification_type = classification['type']
            source = classification.get('source', '')

            logger.info(
                'file_classified',
                key=key,
                classification_type=classification_type,
                source=source,
            )

            # Route Docling JSON files to the appropriate downstream handler
            if classification_type == 'embedding':
                result = await self._handle_processed_file(
                    bucket, key, size, document_data=classification.get('document_data')
                )
                await self._mark_event_completed(idempotency_key)
                return result

            if classification_type == 'metadata_extraction':
                result = await self._handle_metadata_extraction(
                    bucket, key, size, document_data=classification.get('document_data')
                )
                await self._mark_event_completed(idempotency_key)
                return result

            # Agent-produced documents bypass the processing pipeline entirely
            if classification_type == 'skip':
                logger.info(
                    's3_event_skipped_agent_document',
                    bucket=bucket,
                    key=key,
                    size=size,
                    source=source,
                )
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Agent-produced document, skipping processing pipeline',
                }
                await self._mark_event_completed(idempotency_key)
                return skip_result

            # Skip unknown sources
            if classification_type == 'unknown':
                logger.info(
                    's3_event_skipped_no_matching_document',
                    bucket=bucket,
                    key=key,
                    size=size,
                )
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Document not found in database, skipping',
                }
                await self._mark_event_completed(idempotency_key)
                return skip_result

            # classification_type == 'processing': raw document, send to OCR worker
            document_data = classification['document_data']

            # Check if document is already processed
            if document_data.get('alreadyProcessed', False):
                logger.info(
                    'document_already_processed_skipping',
                    key=key,
                    document_id=document_data.get('documentId'),
                    status=document_data.get('status'),
                )
                already_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Document already processed, skipping',
                    'already_processed': True,
                }
                await self._mark_event_completed(idempotency_key)
                return already_result

            s3_url = document_data.get('signedS3Url')
            document_id = document_data.get('documentId')
            organization_id = document_data.get('organizationId')

            # Check for existing active processing jobs to prevent duplicate processing
            if document_id and await self._check_for_active_job_phase(
                document_id, 'PROCESSING'
            ):
                logger.info(
                    'skipping_duplicate_processing',
                    document_id=document_id,
                    key=key,
                    source=source,
                )
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Active processing job already exists for this document, skipping',
                    'skipped_duplicate': True,
                }
                await self._mark_event_completed(idempotency_key)
                return skip_result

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
                    source=source,
                )
                skip_result = {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Job already exists, skipping worker submission',
                    'skipped_existing_job': True,
                }
                await self._mark_event_completed(idempotency_key)
                return skip_result

            child_job_id = job_result.get('job_id') if job_result else None

            # Send document to worker API to process
            result = await self._submit_to_worker(
                s3_url, key, source, document_id, child_job_id, bucket, size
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
            await self._mark_event_completed(idempotency_key)
            return result

    # DocumentSource values (lowercase) that route Docling JSON to embedding
    _EMBEDDING_SOURCES: frozenset[str] = frozenset({'sharepoint', 'user_upload'})
    # DocumentSource values (lowercase) that route Docling JSON to metadata extraction
    _METADATA_EXTRACTION_SOURCES: frozenset[str] = frozenset({'wavv', 'tax_library'})

    async def _fetch_and_classify_document(self, key: str) -> dict[str, Any]:
        """
        Fetch document from Core API and classify how it should be routed.

        Tries to find the document by its S3 key first (raw upload). If not
        found (404), falls back to looking up by OCR S3 key, which indicates
        the incoming file is a Docling JSON.

        Classification types:
        - 'processing': raw document upload (ocrS3Key absent) — send to OCR worker
          regardless of DocumentSource
        - 'embedding': Docling JSON from a sharepoint or user_upload document
        - 'metadata_extraction': Docling JSON from a wavv or tax_library document
        - 'unknown': document not found in the database

        Args:
            key: S3 object key

        Returns:
            Dict with 'type' (routing classification), 'source' (DocumentSource,
            lowercase), and 'document_data' (Core API response payload).

        Raises:
            CoreAPIError: If API call fails with a non-404 error
        """
        # Try lookup by s3Key first (raw document upload)
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint='/api/v1/documents/by-s3-key',
                    params={'s3Key': key},
                )
                if is_successful_response(response):
                    data = response['data']
                    source = data.get('source', '').lower()
                    logger.info(
                        'document_classified_by_s3_key',
                        key=key,
                        source=source,
                        document_id=data.get('documentId'),
                        has_ocr_s3_key=bool(data.get('ocrS3Key')),
                    )
                    # Agent-produced documents are final — skip OCR/embedding pipeline
                    if source == 'agent':
                        logger.info(
                            'agent_document_skipped',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {
                            'type': 'skip',
                            'source': source,
                            'document_data': data,
                        }

                    # ocrS3Key absent → needs OCR processing regardless of source
                    return {
                        'type': 'processing',
                        'source': source,
                        'document_data': data,
                    }
            except httpx.HTTPStatusError as e:
                if e.response.status_code != HTTP_NOT_FOUND:
                    raise CoreAPIError(
                        message='Core API document lookup failed',
                        response={'status_code': e.response.status_code},
                    ) from e
                # 404 — not found by s3Key, try ocrS3Key

        # Fallback: try lookup by ocrS3Key (Docling JSON was uploaded)
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint='/api/v1/documents/by-ocr-s3-key',
                    params={'ocrS3Key': key},
                )
                if is_successful_response(response):
                    data = response['data']
                    source = data.get('source', '').lower()
                    # Agent-produced documents are final — skip pipeline
                    if source == 'agent':
                        logger.info(
                            'agent_document_skipped_ocr_fallback',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {'type': 'skip', 'source': source, 'document_data': data}
                    # Route by DocumentSource enum
                    if source in self._EMBEDDING_SOURCES:
                        classification_type = 'embedding'
                    elif source in self._METADATA_EXTRACTION_SOURCES:
                        classification_type = 'metadata_extraction'
                    else:
                        logger.warning(
                            'unknown_source_for_docling_json_defaulting_to_embedding',
                            key=key,
                            source=source,
                        )
                        classification_type = 'embedding'
                    logger.info(
                        'document_classified_by_ocr_s3_key',
                        key=key,
                        source=source,
                        classification_type=classification_type,
                        document_id=data.get('documentId'),
                    )
                    return {
                        'type': classification_type,
                        'source': source,
                        'document_data': data,
                    }
            except httpx.HTTPStatusError as e:
                if e.response.status_code != HTTP_NOT_FOUND:
                    raise CoreAPIError(
                        message='Core API OCR document lookup failed',
                        response={'status_code': e.response.status_code},
                    ) from e
                # 404 — not found by ocrS3Key either

        logger.warning('document_not_found_in_database', key=key)
        return {'type': 'unknown', 'source': ''}

    async def _try_create_child_job(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
        phase: str,
    ) -> tuple[str | None, bool]:
        """
        Create a child job, returning (child_job_id, was_existing).

        Logs the result and swallows exceptions so that processing can
        continue even if job creation fails.

        Args:
            parent_job_id: Parent ServiceJob ID
            document_id: Document ID
            filename: Document filename
            organization_id: Organization ID
            phase: DocumentStatusPhase (PROCESSING, EMBEDDING, METADATA_EXTRACTION)

        Returns:
            Tuple of (child_job_id, was_existing). Returns (None, False) on failure.
        """
        phase_lower = phase.lower()
        try:
            child_job = await self._create_child_job(
                parent_job_id=parent_job_id,
                document_id=document_id,
                filename=filename,
                organization_id=organization_id,
                phase=phase,
            )
            if child_job.get('success'):
                job_data = child_job.get('data', {})
                child_job_id = job_data.get('id')
                was_existing = job_data.get('wasExisting', False)

                if was_existing:
                    logger.info(
                        'child_job_already_exists',
                        phase=phase_lower,
                        child_job_id=child_job_id,
                        document_id=document_id,
                    )
                else:
                    logger.info(
                        'child_job_created',
                        phase=phase_lower,
                        child_job_id=child_job_id,
                        document_id=document_id,
                    )

                return child_job_id, was_existing
        except Exception as e:
            logger.exception(
                'child_job_creation_failed',
                phase=phase_lower,
                document_id=document_id,
                parent_job_id=parent_job_id,
                error=str(e),
            )
            # Continue processing even if job creation fails

        return None, False

    async def _create_processing_child_job(
        self,
        document_id: str | None,
        organization_id: str | None,
        key: str,
    ) -> dict | None:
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

        parent_job_id = await self._get_parent_job('document', document_id)
        if not (parent_job_id and organization_id):
            return None

        filename = key.rsplit('/', maxsplit=1)[-1]
        child_job_id, was_existing = await self._try_create_child_job(
            parent_job_id=parent_job_id,
            document_id=document_id,
            filename=filename,
            organization_id=organization_id,
            phase='PROCESSING',
        )

        if child_job_id is not None:
            return {
                'job_id': child_job_id,
                'was_existing': was_existing,
            }

        return None

    async def _submit_to_worker(
        self,
        s3_url: str,
        key: str,
        source: str,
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
            source: Document source classification (e.g. 'sharepoint', 'user_upload')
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
            parent_job_id = await self._get_parent_job('document', document_id)

        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document',
            data={
                'document_url': s3_url,
                'document_key': key,
                'source': source,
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
            'source': source,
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

            if is_successful_response(response):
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

    async def _handle_processed_file(
        self,
        bucket: str,
        key: str,
        size: int,
        document_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """
        Handle processed/OCR files for the embedding phase.

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes
            document_data: Pre-fetched document data from _fetch_and_classify_document.
                           If provided, skips the Core API lookup.

        Returns:
            Processing result dictionary
        """
        logger.info(
            'processing_file_for_embedding',
            bucket=bucket,
            key=key,
            size=size,
        )

        if document_data:
            # Use pre-fetched data from classification step
            signed_url = document_data.get('signedS3Url')
            document_id = document_data.get('documentId')
            sharepoint_site_id = document_data.get('sharepointSiteId')
            organization_id = document_data.get('organizationId')
            original_name = document_data.get('originalName')
        else:
            # Fallback: fetch from Core API directly (e.g. for retries)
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
            parent_job_id = await self._get_parent_job('sharepoint', sharepoint_site_id)
        elif document_id:
            parent_job_id = await self._get_parent_job('document', document_id)

        if parent_job_id and document_id and organization_id:
            child_job_id, job_was_existing = await self._try_create_child_job(
                parent_job_id=parent_job_id,
                document_id=document_id,
                filename=filename,
                organization_id=organization_id,
                phase='EMBEDDING',
            )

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

    async def _handle_metadata_extraction(
        self,
        bucket: str,
        key: str,
        size: int,
        document_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """
        Handle Docling JSON files for the metadata extraction phase (wavv / tax_library).

        Args:
            bucket: S3 bucket name
            key: S3 object key
            size: Object size in bytes
            document_data: Pre-fetched document data from _fetch_and_classify_document.
                           If provided, skips the Core API lookup.

        Returns:
            Processing result dictionary
        """
        logger.info(
            'processing_file_for_metadata_extraction',
            bucket=bucket,
            key=key,
            size=size,
        )

        if document_data:
            signed_url = document_data.get('signedS3Url')
            document_id = document_data.get('documentId')
            organization_id = document_data.get('organizationId')
            original_name = document_data.get('originalName')
            source = document_data.get('source', '').lower()
        else:
            # Fallback: fetch from Core API directly (e.g. for retries)
            async with self._core_api_semaphore:
                core_api_response = await self.core_api_client.get(
                    endpoint='/api/v1/documents/by-ocr-s3-key',
                    params={'ocrS3Key': key},
                )

            if not core_api_response.get('success', False):
                raise CoreAPIError(
                    message='Core API OCR document lookup failed',
                    response=core_api_response,
                )

            response_data = core_api_response.get('data', {})
            signed_url = response_data.get('signedS3Url')
            document_id = response_data.get('documentId')
            organization_id = response_data.get('organizationId')
            original_name = response_data.get('originalName')
            source = response_data.get('source', '').lower()

        logger.info(
            'metadata_extraction_document_data_obtained',
            document_id=document_id,
            source=source,
            key=key,
        )

        # Check for existing active metadata extraction jobs to prevent duplicates
        if document_id and await self._check_for_active_job_phase(
            document_id, 'METADATA_EXTRACTION'
        ):
            logger.info(
                'skipping_duplicate_metadata_extraction',
                document_id=document_id,
                key=key,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'document_id': document_id,
                'source': source,
                'message': 'Active metadata extraction job already exists, skipping',
                'skipped_duplicate': True,
            }

        # Extract filename from S3 key
        filename = key.rsplit('/', maxsplit=1)[-1]

        # Retrieve parent job and create child job for metadata extraction
        parent_job_id = None
        child_job_id = None
        job_was_existing = False

        if document_id:
            parent_job_id = await self._get_parent_job('document', document_id)

        if parent_job_id and document_id and organization_id:
            child_job_id, job_was_existing = await self._try_create_child_job(
                parent_job_id=parent_job_id,
                document_id=document_id,
                filename=filename,
                organization_id=organization_id,
                phase='METADATA_EXTRACTION',
            )

        # If job already existed, skip worker submission
        if job_was_existing:
            logger.info(
                'skipping_worker_submission_metadata_extraction_job_exists',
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
                'source': source,
                'message': 'Metadata extraction job already exists, skipping worker submission',
                'skipped_existing_job': True,
            }

        # Send document to worker service for metadata extraction
        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document-metadata',
            data={
                'document_id': document_id,
                'document_url': signed_url,
                'document_key': key,
                'parent_job_id': parent_job_id,
                'child_job_id': child_job_id,
                'organization_id': organization_id,
                'filename': filename,
                'original_filename': original_name,
                'source': source,
            },
        )

        if not worker_response.get('task_id'):
            raise WorkerServiceError(
                message='Worker service metadata extraction request failed',
                response=worker_response,
            )

        logger.info(
            'processed_file_sent_for_metadata_extraction',
            document_id=document_id,
            source=source,
            key=key,
        )

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'document_id': document_id,
            'source': source,
            'message': 'Processed file sent for metadata extraction',
        }

    async def _get_parent_job(self, lookup_type: str, lookup_id: str) -> str | None:
        """
        Retrieve parent job ID from Core API.

        Uses a two-tier cache (Redis distributed + local TTLCache)
        with 30-second TTL to prevent staleness.

        Args:
            lookup_type: Type of lookup ('document' or 'sharepoint')
            lookup_id: The ID to look up

        Returns:
            Parent job ID if found, None otherwise
        """
        cache_key = f'{lookup_type}:{lookup_id}'
        redis_key = f'parent_job:{cache_key}'

        # Check Redis cache first (shared across instances)
        if self._redis_client:
            try:
                cached_value = await self._redis_client.get(redis_key)
                if cached_value:
                    logger.info(
                        'parent_job_retrieved_from_redis',
                        lookup_type=lookup_type,
                        lookup_id=lookup_id,
                        parent_job_id=cached_value,
                    )
                    return cached_value
            except Exception as e:
                logger.warning(
                    'redis_parent_job_check_failed',
                    lookup_type=lookup_type,
                    lookup_id=lookup_id,
                    error=str(e),
                )

        # Check local cache
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_local_cache',
                lookup_type=lookup_type,
                lookup_id=lookup_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # Fetch from Core API
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=f'/api/v1/jobs/parent/{lookup_type}/{lookup_id}'
                )
                if is_successful_response(response):
                    job_id = response['data'].get('id')
                    logger.info(
                        'parent_job_retrieved',
                        lookup_type=lookup_type,
                        lookup_id=lookup_id,
                        parent_job_id=job_id,
                    )

                    # Cache in both local and Redis
                    if job_id:
                        self._parent_job_cache[cache_key] = job_id

                        if self._redis_client:
                            try:
                                await self._redis_client.setex(
                                    redis_key,
                                    30,  # 30 second TTL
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
                    'failed_to_get_parent_job',
                    lookup_type=lookup_type,
                    lookup_id=lookup_id,
                    error=str(e),
                )
            return None

    async def _create_child_job(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
        phase: str,
    ) -> dict:
        """
        Create a child job in Core API for document processing or embedding.
        Uses request throttling to prevent overwhelming Core API.

        Args:
            parent_job_id: Parent ServiceJob ID
            document_id: Document ID
            filename: Document filename
            organization_id: Organization ID
            phase: DocumentStatusPhase ('PROCESSING' or 'EMBEDDING')

        Returns:
            Response from Core API
        """
        phase_config = {
            'PROCESSING': {
                'name_prefix': 'Process',
                'description': 'Processing document with OCR extraction',
            },
            'EMBEDDING': {
                'name_prefix': 'Embed',
                'description': 'Creating embeddings and storing in vector database',
            },
            'METADATA_EXTRACTION': {
                'name_prefix': 'Extract metadata',
                'description': 'Extracting metadata from processed document',
            },
        }

        config = phase_config[phase]

        payload = {
            'jobName': f'{config["name_prefix"]}: {filename}',
            'description': config['description'],
            'triggeredBy': 'system',
            'organizationId': organization_id,
            'parentId': parent_job_id,
            'documentId': document_id,
            'documentStatusPhase': phase,
        }

        logger.info(
            'creating_child_job',
            phase=phase,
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
