"""Job creation, caching and parent-job resolution for S3 event processing."""

import asyncio
from typing import Any

import redis.asyncio as aioredis
import structlog
from cachetools import TTLCache

from app.core.config import settings
from app.handlers.handler_utils import is_successful_response
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


class JobManager:
    """Manages child-job creation and caches parent-job look-ups.

    Uses a two-tier cache (Redis distributed + local TTLCache) for parent
    jobs and a single local TTLCache for active-job phase checks.
    """

    def __init__(
        self,
        core_api_client: CoreAPIClient,
        semaphore: asyncio.Semaphore,
        redis_client: aioredis.Redis | None,
    ) -> None:
        self._core_api_client = core_api_client
        self._semaphore = semaphore
        self._redis_client = redis_client

        self._parent_job_cache: TTLCache = TTLCache(
            maxsize=settings.PARENT_JOB_CACHE_MAXSIZE,
            ttl=settings.PARENT_JOB_CACHE_TTL,
        )
        self._active_job_cache: TTLCache = TTLCache(
            maxsize=settings.ACTIVE_JOB_CACHE_MAXSIZE,
            ttl=settings.ACTIVE_JOB_CACHE_TTL,
        )

    # ------------------------------------------------------------------
    # Active-job phase check
    # ------------------------------------------------------------------

    async def check_active_job_phase(self, document_id: str, phase: str) -> bool:
        """Check if there is an active job for *document_id* in *phase*.

        Returns ``True`` if an active job exists (meaning processing should
        be skipped), ``False`` otherwise.  On API error, defaults to
        ``True`` to prevent duplicate work.
        """
        cache_key = f'active_job:{document_id}:{phase}'

        if cache_key in self._active_job_cache:
            cached_result = self._active_job_cache[cache_key]
            logger.debug(
                'active_job_phase_check_from_cache',
                document_id=document_id,
                phase=phase,
                has_active_job=cached_result,
            )
            return cached_result

        async with self._semaphore:
            try:
                response = await self._core_api_client.get(
                    endpoint=f'/api/v1/jobs/by-document/{document_id}/has-active-phase/{phase}'
                )
            except Exception as e:
                logger.exception(
                    'failed_to_check_active_jobs_phase',
                    document_id=document_id,
                    phase=phase,
                    error=str(e),
                )
                return True  # Safer: assume active to prevent duplicates

            if is_successful_response(response):
                has_active_job = response['data'].get('hasActiveJob', False)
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

            logger.warning(
                'active_job_phase_check_unsuccessful',
                document_id=document_id,
                phase=phase,
                response=response,
            )
            return False

    # ------------------------------------------------------------------
    # Parent-job resolution (two-tier cache)
    # ------------------------------------------------------------------

    async def get_parent_job(self, lookup_type: str, lookup_id: str) -> str | None:
        """Retrieve the parent job ID for *lookup_type*/*lookup_id*.

        Checks Redis (distributed), then local TTLCache, then Core API.
        """
        cache_key = f'{lookup_type}:{lookup_id}'
        redis_key = f'parent_job:{cache_key}'

        # 1. Redis (shared across instances)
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

        # 2. Local TTLCache
        if cache_key in self._parent_job_cache:
            cached_job_id = self._parent_job_cache[cache_key]
            logger.info(
                'parent_job_retrieved_from_local_cache',
                lookup_type=lookup_type,
                lookup_id=lookup_id,
                parent_job_id=cached_job_id,
            )
            return cached_job_id

        # 3. Core API
        async with self._semaphore:
            try:
                response = await self._core_api_client.get(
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

                    if job_id:
                        self._parent_job_cache[cache_key] = job_id
                        if self._redis_client:
                            try:
                                await self._redis_client.setex(
                                    redis_key,
                                    settings.PARENT_JOB_REDIS_TTL,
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

    # ------------------------------------------------------------------
    # Child-job creation
    # ------------------------------------------------------------------

    async def create_child_job(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
        phase: str,
    ) -> dict:
        """Create a child job in Core API for *phase*.

        Returns the raw Core API response dict.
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

        async with self._semaphore:
            return await self._core_api_client.post(
                endpoint='/api/v1/jobs',
                data=payload,
            )

    async def try_create_child_job(
        self,
        parent_job_id: str,
        document_id: str,
        filename: str,
        organization_id: str,
        phase: str,
    ) -> tuple[str | None, bool]:
        """Create a child job, returning ``(child_job_id, was_existing)``.

        Swallows exceptions so processing can continue even when job
        creation fails.
        """
        phase_lower = phase.lower()
        try:
            child_job = await self.create_child_job(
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

        return None, False

    async def create_processing_child_job(
        self,
        document_id: str | None,
        organization_id: str | None,
        key: str,
    ) -> dict[str, Any] | None:
        """Convenience wrapper for the PROCESSING phase.

        Resolves the parent job automatically and returns
        ``{'job_id': ..., 'was_existing': ...}`` or ``None``.
        """
        if not document_id:
            return None

        parent_job_id = await self.get_parent_job('document', document_id)
        if not (parent_job_id and organization_id):
            return None

        filename = key.rsplit('/', maxsplit=1)[-1]
        child_job_id, was_existing = await self.try_create_child_job(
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
