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

# Sources that should skip the processing pipeline entirely
_SKIP_SOURCES: frozenset[str] = frozenset({'agent', 'wavv'})


class S3EventHandler:
    """Handler for S3 events received via native S3 -> SQS notifications.

    Implements the MessageHandlerProtocol.
    """

    # DocumentSource values (lowercase) that route Docling JSON to embedding
    _EMBEDDING_SOURCES: frozenset[str] = frozenset({'sharepoint', 'user_upload'})
    # DocumentSource values (lowercase) that route Docling JSON to metadata extraction
    _METADATA_EXTRACTION_SOURCES: frozenset[str] = frozenset({'tax_library'})

    def __init__(
        self,
        core_api_client: CoreAPIClient | None = None,
        worker_service_client: WorkerServiceClient | None = None,
    ) -> None:
        self.core_api_client = core_api_client or CoreAPIClient()
        self.worker_service_client = worker_service_client or WorkerServiceClient()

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

            # --- Guard: skipped documents (agent, wavv, etc.) ---
            if classification_type == 'skip':
                logger.info(
                    's3_event_skipped',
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
                    'message': 'Document skipped from processing pipeline',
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

        # Resolve parent job for worker payload
        parent_job_id = None
        if document_id:
            parent_job_id = await self.jobs.get_parent_job('document', document_id)

        return await self._post_to_worker(
            endpoint='/api/v1/tasks/document',
            payload={
                'document_url': s3_url,
                'document_key': key,
                'parent_job_id': parent_job_id,
                'child_job_id': child_job_id,
            },
            phase='processing',
            bucket=bucket,
            key=key,
            size=size,
            source=source,
            document_id=document_id,
        )

    # ------------------------------------------------------------------
    # Document classification
    # ------------------------------------------------------------------

    @staticmethod
    def _classify_source(
        source: str,
        data: dict[str, Any],
        key: str,
        *,
        is_ocr_lookup: bool,
    ) -> dict[str, Any] | None:
        """Classify a document by its source. Shared by both lookup branches.

        Returns a classification dict if the source can be resolved, or
        ``None`` if the caller should fall through to the next lookup.
        """
        if source in _SKIP_SOURCES:
            logger.info(
                'document_skipped_by_source',
                key=key,
                source=source,
                document_id=data.get('documentId'),
                is_ocr_lookup=is_ocr_lookup,
            )
            return {'type': 'skip', 'source': source, 'document_data': data}

        if not is_ocr_lookup:
            # Raw upload — route to OCR processing
            return {'type': 'processing', 'source': source, 'document_data': data}

        # OCR lookup — route Docling JSON to downstream phase
        if source in S3EventHandler._EMBEDDING_SOURCES:
            classification_type = 'embedding'
        elif source in S3EventHandler._METADATA_EXTRACTION_SOURCES:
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
        return {'type': classification_type, 'source': source, 'document_data': data}

    async def _lookup_document(
        self, endpoint: str, params: dict[str, str], error_label: str
    ) -> dict[str, Any] | None:
        """Look up a document via Core API, returning response data or None on 404."""
        async with self._core_api_semaphore:
            try:
                response = await self.core_api_client.get(
                    endpoint=endpoint, params=params
                )
                if is_successful_response(response):
                    return response['data']
            except httpx.HTTPStatusError as e:
                if e.response.status_code != HTTP_NOT_FOUND:
                    raise CoreAPIError(
                        message=error_label,
                        response={'status_code': e.response.status_code},
                    ) from e
        return None

    async def _fetch_and_classify_document(self, key: str) -> dict[str, Any]:
        """Fetch document from Core API and classify how it should be routed.

        Tries lookup by ``s3Key`` first (raw upload).  If not found (404),
        falls back to ``ocrS3Key`` (Docling JSON).

        Classification types:
        - ``processing`` — raw document upload, send to OCR worker
        - ``embedding`` — Docling JSON from sharepoint / user_upload
        - ``metadata_extraction`` — Docling JSON from tax_library
        - ``skip`` — agent-produced or wavv document
        - ``unknown`` — document not found
        """
        # Try lookup by s3Key (raw document upload)
        data = await self._lookup_document(
            '/api/v1/documents/by-s3-key',
            {'s3Key': key},
            'Core API document lookup failed',
        )
        if data:
            source = data.get('source', '').lower()
            logger.info(
                'document_classified_by_s3_key',
                key=key,
                source=source,
                document_id=data.get('documentId'),
                has_ocr_s3_key=bool(data.get('ocrS3Key')),
            )
            result = self._classify_source(source, data, key, is_ocr_lookup=False)
            if result:
                return result

        # Fallback: lookup by ocrS3Key (Docling JSON)
        data = await self._lookup_document(
            '/api/v1/documents/by-ocr-s3-key',
            {'ocrS3Key': key},
            'Core API OCR document lookup failed',
        )
        if data:
            source = data.get('source', '').lower()
            result = self._classify_source(source, data, key, is_ocr_lookup=True)
            if result:
                return result

        logger.warning('document_not_found_in_database', key=key)
        return {'type': 'unknown', 'source': ''}

    # ------------------------------------------------------------------
    # Worker submission (shared by raw processing and Docling output)
    # ------------------------------------------------------------------

    async def _post_to_worker(
        self,
        *,
        endpoint: str,
        payload: dict[str, Any],
        phase: str,
        bucket: str,
        key: str,
        size: int,
        source: str,
        document_id: str | None = None,
    ) -> dict[str, Any]:
        """POST a payload to the worker service and return a standard result dict."""
        worker_response = await self.worker_service_client.post(
            endpoint=endpoint, data=payload
        )
        _validate_worker_response(worker_response, phase)

        logger.info(
            'processed_file_sent_for_phase',
            phase=phase,
            document_id=document_id,
            key=key,
        )

        return {
            'processed': True,
            'bucket': bucket,
            'key': key,
            'size': size,
            'source': source,
            'document_id': document_id,
            'message': 'Processed file sent for ' + phase,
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

        logger.info(
            'processing_file_for_phase',
            phase=phase_lower,
            bucket=bucket,
            key=key,
            size=size,
        )

        doc = await self._resolve_docling_document_data(key, phase_lower, document_data)
        signed_url = doc['signedS3Url']
        document_id = doc['documentId']
        organization_id = doc['organizationId']
        original_name = doc['originalName']
        source = doc['source']
        sharepoint_site_id = doc['sharepointSiteId']

        logger.info(
            'document_data_obtained',
            phase=phase_lower,
            document_id=document_id,
            key=key,
        )

        # Guard: active job already running for this phase
        if document_id and await self.jobs.check_active_job_phase(document_id, phase):
            logger.info(
                'skipping_duplicate_phase',
                phase=phase_lower,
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
                'skipping_worker_submission_job_exists',
                phase=phase_lower,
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

        return await self._post_to_worker(
            endpoint=worker_endpoint,
            payload=worker_payload,
            phase=phase_lower,
            bucket=bucket,
            key=key,
            size=size,
            source=source,
            document_id=document_id,
        )
