import asyncio
from typing import Any
from urllib.parse import unquote_plus

import httpx
import structlog

from app.core.config import settings
from app.core.constants import HTTP_NOT_FOUND
from app.core.exceptions import CoreAPIError
from app.handlers.handler_utils import _validate_worker_response, is_successful_response
from app.handlers.idempotency import EventIdempotencyManager
from app.handlers.job_manager import JobManager
from app.handlers.protocol import ProcessingResult
from app.schemas.message import S3Event, S3ObjectInfo
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()


class S3EventHandler:
    """Handler for S3 events received via native S3 -> SQS notifications.

    Implements the MessageHandlerProtocol.
    """

    # DocumentSource values (lowercase) that route Docling JSON to embedding
    _EMBEDDING_SOURCES: frozenset[str] = frozenset({'sharepoint', 'user_upload'})
    # DocumentSource values (lowercase) that route Docling JSON to metadata extraction
    _METADATA_EXTRACTION_SOURCES: frozenset[str] = frozenset({'wavv', 'tax_library'})

    def __init__(self) -> None:
        self.core_api_client = CoreAPIClient()
        self.worker_service_client = WorkerServiceClient()

        self._core_api_semaphore = asyncio.Semaphore(settings.CORE_API_MAX_CONCURRENT)

        self.idempotency = EventIdempotencyManager()
        self.jobs = JobManager(
            core_api_client=self.core_api_client,
            semaphore=self._core_api_semaphore,
            redis_client=self.idempotency.redis_client,
        )

    # ------------------------------------------------------------------
    # Public entry point
    # ------------------------------------------------------------------

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """Process S3 event notification received via SQS."""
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
        # + for spaces). Decode so it matches the raw key stored in the database.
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

    # ------------------------------------------------------------------
    # Idempotency
    # ------------------------------------------------------------------

    async def _check_idempotency(
        self, bucket: str, key: str, size: int, idempotency_key: str
    ) -> dict[str, Any] | None:
        """Return a result dict if the event should be skipped, else ``None``."""
        if await self.idempotency.check_processed(idempotency_key):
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

        if not await self.idempotency.mark_processing(idempotency_key):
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

    # ------------------------------------------------------------------
    # ObjectCreated routing (guard-clause style)
    # ------------------------------------------------------------------

    async def _handle_object_created(
        self, bucket: str, key: str, size: int | None, s3_object: S3ObjectInfo
    ) -> dict[str, Any]:
        """Handle S3 ObjectCreated event with idempotency."""
        size = size or 0

        idempotency_key = self.idempotency.generate_key(bucket, key, s3_object)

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
            classification = await self._fetch_and_classify_document(key)
            classification_type = classification['type']
            source = classification.get('source', '')

            logger.info(
                'file_classified',
                key=key,
                classification_type=classification_type,
                source=source,
            )

            # --- Guard: Docling JSON → embedding / metadata extraction ---
            if classification_type in ('embedding', 'metadata_extraction'):
                phase_map = {
                    'embedding': ('EMBEDDING', '/api/v1/tasks/document-embed'),
                    'metadata_extraction': (
                        'METADATA_EXTRACTION',
                        '/api/v1/tasks/document-metadata',
                    ),
                }
                phase, worker_endpoint = phase_map[classification_type]
                result = await self._handle_docling_output(
                    bucket,
                    key,
                    size,
                    phase=phase,
                    worker_endpoint=worker_endpoint,
                    document_data=classification.get('document_data'),
                )
                await self.idempotency.mark_completed(idempotency_key)
                return result

            # --- Guard: agent-produced documents bypass pipeline ---
            if classification_type == 'skip':
                logger.info(
                    's3_event_skipped_agent_document',
                    bucket=bucket,
                    key=key,
                    size=size,
                    source=source,
                )
                await self.idempotency.mark_completed(idempotency_key)
                return {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Agent-produced document, skipping processing pipeline',
                }

            # --- Guard: unknown source ---
            if classification_type == 'unknown':
                logger.info(
                    's3_event_skipped_no_matching_document',
                    bucket=bucket,
                    key=key,
                    size=size,
                )
                await self.idempotency.mark_completed(idempotency_key)
                return {
                    'processed': False,
                    'bucket': bucket,
                    'key': key,
                    'size': size,
                    'source': source,
                    'message': 'Document not found in database, skipping',
                }

            # --- Only 'processing' reaches here: raw document → OCR worker ---
            result = await self._process_raw_document(
                bucket, key, size, source, classification
            )
        except Exception as e:
            await self.idempotency.clear_processing(idempotency_key)
            logger.exception(
                's3_event_processing_failed',
                key=key,
                idempotency_key=idempotency_key,
                error=str(e),
            )
            raise
        else:
            await self.idempotency.mark_completed(idempotency_key)
            return result

    async def _process_raw_document(
        self,
        bucket: str,
        key: str,
        size: int,
        source: str,
        classification: dict[str, Any],
    ) -> dict[str, Any]:
        """Handle the ``processing`` classification: send raw document to OCR worker."""
        document_data = classification['document_data']

        # Already processed?
        if document_data.get('alreadyProcessed', False):
            logger.info(
                'document_already_processed_skipping',
                key=key,
                document_id=document_data.get('documentId'),
                status=document_data.get('status'),
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': source,
                'message': 'Document already processed, skipping',
                'already_processed': True,
            }

        s3_url = document_data.get('signedS3Url')
        document_id = document_data.get('documentId')
        organization_id = document_data.get('organizationId')

        # Active processing job already running?
        if document_id and await self.jobs.check_active_job_phase(
            document_id, 'PROCESSING'
        ):
            logger.info(
                'skipping_duplicate_processing',
                document_id=document_id,
                key=key,
                source=source,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': source,
                'message': 'Active processing job already exists for this document, skipping',
                'skipped_duplicate': True,
            }

        # Create child job
        job_result = await self.jobs.create_processing_child_job(
            document_id, organization_id, key
        )

        if job_result and job_result.get('was_existing'):
            logger.info(
                'skipping_worker_submission_job_exists',
                document_id=document_id,
                job_id=job_result.get('job_id'),
                key=key,
                source=source,
            )
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'source': source,
                'message': 'Job already exists, skipping worker submission',
                'skipped_existing_job': True,
            }

        child_job_id = job_result.get('job_id') if job_result else None

        return await self._submit_to_worker(
            s3_url, key, source, document_id, child_job_id, bucket, size
        )

    # ------------------------------------------------------------------
    # Document classification
    # ------------------------------------------------------------------

    async def _fetch_and_classify_document(self, key: str) -> dict[str, Any]:
        """Fetch document from Core API and classify how it should be routed.

        Tries lookup by ``s3Key`` first (raw upload).  If not found (404),
        falls back to ``ocrS3Key`` (Docling JSON).

        Classification types:
        - ``processing`` — raw document upload, send to OCR worker
        - ``embedding`` — Docling JSON from sharepoint / user_upload
        - ``metadata_extraction`` — Docling JSON from wavv / tax_library
        - ``skip`` — agent-produced document
        - ``unknown`` — document not found
        """
        # Try lookup by s3Key (raw document upload)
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
                    if source == 'agent':
                        logger.info(
                            'agent_document_skipped',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {'type': 'skip', 'source': source, 'document_data': data}

                    # TEMPORARY: Skip worker-service processing for WAVV-uploaded
                    # documents. Remove this block once processing is re-enabled.
                    if source == 'wavv':
                        logger.info(
                            'wavv_document_processing_disabled',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {'type': 'skip', 'source': source, 'document_data': data}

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

        # Fallback: lookup by ocrS3Key (Docling JSON)
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint='/api/v1/documents/by-ocr-s3-key',
                    params={'ocrS3Key': key},
                )
                if is_successful_response(response):
                    data = response['data']
                    source = data.get('source', '').lower()
                    if source == 'agent':
                        logger.info(
                            'agent_document_skipped_ocr_fallback',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {'type': 'skip', 'source': source, 'document_data': data}

                    # TEMPORARY: Skip worker-service processing for WAVV-uploaded
                    # documents. Remove this block once processing is re-enabled.
                    if source == 'wavv':
                        logger.info(
                            'wavv_document_processing_disabled',
                            key=key,
                            document_id=data.get('documentId'),
                        )
                        return {'type': 'skip', 'source': source, 'document_data': data}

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

        logger.warning('document_not_found_in_database', key=key)
        return {'type': 'unknown', 'source': ''}

    # ------------------------------------------------------------------
    # Worker submission
    # ------------------------------------------------------------------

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
        """Submit document to the worker service for processing."""
        parent_job_id = None
        if document_id:
            parent_job_id = await self.jobs.get_parent_job('document', document_id)

        worker_response = await self.worker_service_client.post(
            endpoint='/api/v1/tasks/document',
            data={
                'document_url': s3_url,
                'document_key': key,
                'parent_job_id': parent_job_id,
                'child_job_id': child_job_id,
            },
        )

        _validate_worker_response(worker_response, 'processing')

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'source': source,
            'message': 'Object created event processed successfully',
        }

    # ------------------------------------------------------------------
    # Docling output handling
    # ------------------------------------------------------------------

    async def _resolve_docling_document_data(
        self,
        key: str,
        phase_lower: str,
        document_data: dict[str, Any] | None,
    ) -> dict[str, Any]:
        """Resolve document fields from pre-fetched data or Core API fallback."""
        if document_data:
            return {
                'signedS3Url': document_data.get('signedS3Url'),
                'documentId': document_data.get('documentId'),
                'organizationId': document_data.get('organizationId'),
                'originalName': document_data.get('originalName'),
                'source': document_data.get('source', '').lower(),
                'sharepointSiteId': document_data.get('sharepointSiteId'),
            }

        async with self._core_api_semaphore:
            core_api_response = await self.core_api_client.get(
                endpoint='/api/v1/documents/by-ocr-s3-key',
                params={'ocrS3Key': key},
            )

        if not core_api_response.get('success', False):
            raise CoreAPIError(
                message='Core API document lookup failed for ' + phase_lower,
                response=core_api_response,
            )

        data = core_api_response.get('data', {})
        return {
            'signedS3Url': data.get('signedS3Url'),
            'documentId': data.get('documentId'),
            'organizationId': data.get('organizationId'),
            'originalName': data.get('originalName'),
            'source': data.get('source', '').lower(),
            'sharepointSiteId': data.get('sharepointSiteId'),
        }

    async def _handle_docling_output(
        self,
        bucket: str,
        key: str,
        size: int,
        *,
        phase: str,
        worker_endpoint: str,
        document_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Handle Docling JSON output for a downstream phase."""
        phase_lower = phase.lower()

        # Pre-compute log event names to avoid f-strings in logger calls (G004)
        event_processing = 'processing_file_for_' + phase_lower
        event_data_obtained = phase_lower + '_document_data_obtained'
        event_skip_duplicate = 'skipping_duplicate_' + phase_lower
        event_skip_job_exists = (
            'skipping_worker_submission_' + phase_lower + '_job_exists'
        )
        event_sent = 'processed_file_sent_for_' + phase_lower

        logger.info(event_processing, bucket=bucket, key=key, size=size)

        doc = await self._resolve_docling_document_data(key, phase_lower, document_data)
        signed_url = doc['signedS3Url']
        document_id = doc['documentId']
        organization_id = doc['organizationId']
        original_name = doc['originalName']
        source = doc['source']
        sharepoint_site_id = doc['sharepointSiteId']

        logger.info(event_data_obtained, document_id=document_id, key=key)

        # Guard: active job already running for this phase
        if document_id and await self.jobs.check_active_job_phase(document_id, phase):
            logger.info(event_skip_duplicate, document_id=document_id, key=key)
            return {
                'processed': False,
                'bucket': bucket,
                'key': key,
                'size': size,
                'document_id': document_id,
                'source': source,
                'message': 'Active ' + phase_lower + ' job already exists, skipping',
                'skipped_duplicate': True,
            }

        filename = key.rsplit('/', maxsplit=1)[-1]

        # Resolve parent job and create child job
        parent_job_id = None
        child_job_id = None
        job_was_existing = False

        if sharepoint_site_id:
            parent_job_id = await self.jobs.get_parent_job(
                'sharepoint', sharepoint_site_id
            )
        elif document_id:
            parent_job_id = await self.jobs.get_parent_job('document', document_id)

        if parent_job_id and document_id and organization_id:
            child_job_id, job_was_existing = await self.jobs.try_create_child_job(
                parent_job_id=parent_job_id,
                document_id=document_id,
                filename=filename,
                organization_id=organization_id,
                phase=phase,
            )

        # Guard: job already existed
        if job_was_existing:
            logger.info(
                event_skip_job_exists,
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
                'message': phase + ' job already exists, skipping worker submission',
                'skipped_existing_job': True,
            }

        if not document_id or not organization_id:
            raise CoreAPIError(
                message=(
                    f'Cannot dispatch {phase_lower}: '
                    f'missing document_id or organization_id for key {key}'
                ),
                response={
                    'document_id': document_id,
                    'organization_id': organization_id,
                },
            )

        # Build and send worker payload
        worker_payload: dict[str, Any] = {
            'document_id': document_id,
            'document_url': signed_url,
            'document_key': key,
            'parent_job_id': parent_job_id,
            'child_job_id': child_job_id,
            'organization_id': organization_id,
            'filename': filename,
            'original_filename': original_name,
        }
        if sharepoint_site_id:
            worker_payload['sharepoint_site_id'] = sharepoint_site_id
        if source:
            worker_payload['source'] = source

        worker_response = await self.worker_service_client.post(
            endpoint=worker_endpoint,
            data=worker_payload,
        )
        _validate_worker_response(worker_response, phase_lower)

        logger.info(event_sent, document_id=document_id, key=key)

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'document_id': document_id,
            'source': source,
            'message': 'Processed file sent for ' + phase_lower,
        }
