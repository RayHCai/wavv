"""
SharePoint sync service for fetching files from Microsoft SharePoint.

Handles the full sync flow:
1. Fetch temporary access token from Core API
2. Fetch files from SharePoint using Microsoft Graph API
3. Upload files to S3
4. Retry token fetch if token becomes invalid
"""

import time
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

import aioboto3
import aiohttp
import structlog

from app.core.config import settings
from app.core.constants import SHAREPOINT_UPLOAD_FAILURE_REASON
from app.schemas.sharepoint import FileMetadata, SyncResult
from app.services.core_api_client import CoreAPIClient
from app.services.sharepoint_graph_client import (
    MicrosoftAPIError,
    SharePointGraphClient,
    TokenExpiredError,
)

logger = structlog.get_logger()

T = TypeVar('T')


class SharePointSyncError(Exception):
    """Base exception for SharePoint sync errors."""


class TokenFetchError(SharePointSyncError):
    """Raised when fetching token from Core API fails."""


# Re-export for backward compatibility (used by sharepoint_sync_handler)
__all__ = [
    'MicrosoftAPIError',
    'SharePointSyncError',
    'SharePointSyncService',
    'TokenExpiredError',
    'TokenFetchError',
]


class SharePointSyncService:
    """Service for syncing files from SharePoint to S3."""

    def __init__(
        self,
        core_api_client: CoreAPIClient | None = None,
        http_session: aiohttp.ClientSession | None = None,
    ):
        self.core_api_client = core_api_client or CoreAPIClient()
        self.graph_client = SharePointGraphClient(http_session)
        self._http_session = http_session
        self._s3_session = None

    # ------------------------------------------------------------------
    # Token management
    # ------------------------------------------------------------------

    async def _fetch_access_token(self, user_id: str) -> str:
        """Fetch temporary SharePoint access token from Core API.

        Raises:
            TokenFetchError: If fetching token fails
        """
        try:
            response = await self.core_api_client.post(
                endpoint='/api/v1/internal/auth/sharepoint-token',
                data={'userId': user_id},
            )
        except Exception as e:
            logger.exception('token_fetch_error', user_id=user_id, error=str(e))
            msg = f'Token fetch error ({type(e).__name__}): {e!s}'
            raise TokenFetchError(msg) from e

        if not response.get('success'):
            msg = f'Failed to fetch SharePoint token: {response}'
            raise TokenFetchError(msg)

        access_token = response.get('data', {}).get('accessToken')
        if not access_token:
            msg = 'Token response missing accessToken field'
            raise TokenFetchError(msg)

        logger.info('sharepoint_token_fetched', user_id=user_id)
        return access_token

    async def _with_token_retry(
        self,
        user_id: str,
        access_token: str,
        operation: Callable[[str], Awaitable[T]],
        max_retries: int = settings.MAX_TOKEN_RETRIES,
    ) -> tuple[T, str]:
        """Execute an async operation, refreshing the access token on TokenExpiredError."""
        retries = 0
        while True:
            try:
                result = await operation(access_token)
            except TokenExpiredError:
                retries += 1
                if retries >= max_retries:
                    logger.exception(
                        'sharepoint_token_expired_max_retries',
                        user_id=user_id,
                        retry_count=retries,
                    )
                    raise
                logger.warning(
                    'sharepoint_token_expired_retrying',
                    user_id=user_id,
                    retry_count=retries,
                )
                access_token = await self._fetch_access_token(user_id)
            else:
                return result, access_token

    # ------------------------------------------------------------------
    # Orchestration
    # ------------------------------------------------------------------

    async def sync_user_files(
        self,
        user_id: str,
        site_id: str,
        selected_sharepoint_site_id: str,
        parent_job_id: str | None = None,
    ) -> SyncResult:
        """Sync SharePoint files for a user from a specific site."""
        start_time = time.time()
        result = SyncResult(success=False, user_id=user_id)

        try:
            logger.info(
                'sharepoint_sync_started',
                user_id=user_id,
                site_id=site_id,
            )

            # 1. Fetch access token from Core API
            access_token = await self._fetch_access_token(user_id)

            # 2. Fetch files from SharePoint with retry logic for token expiry
            files, access_token = await self._with_token_retry(
                user_id,
                access_token,
                lambda token: self.graph_client.fetch_sharepoint_files(token, site_id),
            )

            result.files_processed = len(files)

            logger.info(
                'sharepoint_files_fetched',
                user_id=user_id,
                file_count=len(files),
            )

            # 3. Upload files to S3 with retry logic for token expiry
            (uploaded, skipped), access_token = await self._with_token_retry(
                user_id,
                access_token,
                lambda token: self._upload_files_to_s3(
                    files,
                    token,
                    selected_sharepoint_site_id,
                    parent_job_id,
                ),
            )

            result.files_uploaded = uploaded
            result.files_skipped = skipped
            result.success = True
            result.sync_duration_seconds = time.time() - start_time

            logger.info(
                'sharepoint_sync_completed',
                user_id=user_id,
                files_processed=result.files_processed,
                files_uploaded=result.files_uploaded,
                files_skipped=result.files_skipped,
                duration_seconds=result.sync_duration_seconds,
            )

        except TokenFetchError as e:
            error_msg = f'Failed to fetch access token: {e!s}'
            cause_type = type(e.__cause__).__name__ if e.__cause__ else None
            logger.exception(
                'sharepoint_sync_token_fetch_failed',
                user_id=user_id,
                error=error_msg,
                cause_type=cause_type,
            )
            result.errors.append(error_msg)

        except Exception as e:
            error_msg = str(e)
            logger.exception(
                'sharepoint_sync_error',
                user_id=user_id,
                error=error_msg,
            )
            result.errors.append(error_msg)
            raise

        finally:
            result.sync_duration_seconds = time.time() - start_time

        return result

    # ------------------------------------------------------------------
    # Core API helpers
    # ------------------------------------------------------------------

    async def _fetch_existing_documents_for_site(
        self, selected_sharepoint_site_id: str
    ) -> dict[str, dict]:
        """Fetch all existing documents for a SharePoint site from Core API.

        Returns a lookup map keyed by originalName for unchanged-file checks.
        """
        try:
            response = await self.core_api_client.get(
                endpoint=f'/api/v1/internal/documents/by-sharepoint-site/{selected_sharepoint_site_id}'
            )
            if response.get('success'):
                docs = response.get('data', [])
                lookup: dict[str, dict] = {}
                for doc in docs:
                    name = doc.get('originalName')
                    if name:
                        lookup[name] = doc
                return lookup
        except Exception as e:
            logger.exception(
                'failed_to_fetch_existing_documents',
                site_id=selected_sharepoint_site_id,
                error=str(e),
            )
        return {}

    async def _get_organization_id(
        self, selected_sharepoint_site_id: str
    ) -> str | None:
        """Get organization ID for a SharePoint site."""
        try:
            site_response = await self.core_api_client.get(
                endpoint=f'/api/v1/sharepoint/sites/{selected_sharepoint_site_id}'
            )

            if not site_response.get('success'):
                logger.error(
                    'failed_to_get_sharepoint_site',
                    site_id=selected_sharepoint_site_id,
                )
            else:
                organization_id = site_response.get('data', {}).get('organizationId')

                if not organization_id:
                    logger.error(
                        'no_organization_id_for_site',
                        site_id=selected_sharepoint_site_id,
                    )
                else:
                    return organization_id

        except Exception as e:
            logger.exception(
                'error_getting_organization_id',
                site_id=selected_sharepoint_site_id,
                error=str(e),
            )

        return None

    async def _create_pending_upload_job(
        self,
        file_meta: FileMetadata,
        file_hash: str,
        selected_sharepoint_site_id: str,
        organization_id: str,
        parent_job_id: str | None,
    ) -> tuple[str | None, str | None]:
        """Create document and pending upload job atomically BEFORE uploading to S3."""
        if not parent_job_id:
            return None, None

        try:
            response = await self.core_api_client.post(
                endpoint='/api/v1/internal/documents/create-with-job',
                data={
                    'originalName': file_meta.name,
                    'filesize': file_meta.size,
                    'mimeType': file_meta.mime_type or 'application/octet-stream',
                    'fileHash': file_hash,
                    's3Bucket': settings.S3_UPLOAD_BUCKET,
                    's3Region': settings.AWS_REGION,
                    'sharepointSiteId': selected_sharepoint_site_id,
                    'organizationId': organization_id,
                    'source': 'SHAREPOINT',
                    'metadata': {
                        'source': 'sharepoint',
                        'uploadedAt': time.time(),
                        'lastModifiedDateTime': file_meta.last_modified.isoformat()
                        if file_meta.last_modified
                        else None,
                        'sharepointWebUrl': file_meta.web_url,
                    },
                    'parentJobId': parent_job_id,
                    'jobStatus': 'PENDING',
                    'jobName': f'Upload: {file_meta.name}',
                    'description': 'Uploading document to temporary S3 storage',
                },
            )

            if response.get('success'):
                data = response.get('data', {})
                job_id = data.get('jobId')
                document_id = data.get('documentId')
                s3_key = data.get('s3Key')

                logger.info(
                    'document_and_job_created_atomically',
                    file_name=file_meta.name,
                    job_id=job_id,
                    document_id=document_id,
                    s3_key=s3_key,
                )

                return job_id, s3_key

        except Exception as e:
            logger.exception(
                'atomic_job_creation_failed',
                file_name=file_meta.name,
                error=str(e),
            )
            return None, None

        return None, None

    async def _safe_update_job_status(
        self,
        job_id: str | None,
        status: str,
        error_message: str | None = None,
    ) -> None:
        """Safely update job status, handling errors gracefully."""
        if not job_id:
            return

        try:
            payload: dict[str, Any] = {'status': status}
            if status == 'FAILED' and error_message:
                payload['failureReason'] = SHAREPOINT_UPLOAD_FAILURE_REASON
                payload['failureMessage'] = error_message

            response = await self.core_api_client.patch(
                endpoint=f'/api/v1/jobs/{job_id}/status',
                data=payload,
            )

            logger.info(
                'job_status_updated',
                job_id=job_id,
                status=status,
                success=response.get('success'),
            )

        except Exception as e:
            logger.exception(
                'job_status_update_failed',
                job_id=job_id,
                status=status,
                error=str(e),
            )

    # ------------------------------------------------------------------
    # S3 upload
    # ------------------------------------------------------------------

    def _ensure_s3_session(self) -> None:
        """Create S3 session if it doesn't exist."""
        if not self._s3_session:
            self._s3_session = aioboto3.Session(region_name=settings.AWS_REGION)

    async def _upload_to_s3(
        self,
        file_content: bytes,
        s3_key: str,
        metadata: dict[str, str] | None = None,
    ) -> bool:
        """Upload file content to S3."""
        if self._s3_session is None:
            logger.error('s3_session_not_initialized', s3_key=s3_key)
            return False

        try:
            put_kwargs: dict[str, Any] = {
                'Bucket': settings.S3_UPLOAD_BUCKET,
                'Key': s3_key,
                'Body': file_content,
            }
            if metadata:
                put_kwargs['Metadata'] = metadata

            async with self._s3_session.client('s3') as s3:
                await s3.put_object(**put_kwargs)
        except Exception as e:
            logger.exception('s3_upload_error', s3_key=s3_key, error=str(e))
            return False
        else:
            return True

    # ------------------------------------------------------------------
    # File upload pipeline
    # ------------------------------------------------------------------

    async def _upload_files_to_s3(
        self,
        files: list[FileMetadata],
        access_token: str,
        selected_sharepoint_site_id: str,
        parent_job_id: str | None = None,
    ) -> tuple[int, int]:
        """Upload files to S3 with streaming to avoid memory issues.

        Skips files whose ``lastModifiedDateTime`` has not changed since the
        previous sync (compared via document metadata in the database).
        """
        uploaded_count = 0
        skipped_count = 0
        headers = {'Authorization': f'Bearer {access_token}'}

        self._ensure_s3_session()

        organization_id = await self._get_organization_id(selected_sharepoint_site_id)
        if not organization_id:
            logger.error(
                'cannot_upload_files_no_organization_id',
                selected_sharepoint_site_id=selected_sharepoint_site_id,
            )
            return 0, 0

        existing_docs = await self._fetch_existing_documents_for_site(
            selected_sharepoint_site_id
        )

        async with self.graph_client._get_http_session() as session:
            for file_meta in files:
                job_id = None
                try:
                    # Check if the file is unchanged since last sync
                    last_modified_iso = (
                        file_meta.last_modified.isoformat()
                        if file_meta.last_modified
                        else None
                    )
                    existing_doc = existing_docs.get(file_meta.name)
                    if existing_doc and last_modified_iso:
                        stored_metadata = existing_doc.get('metadata') or {}
                        stored_last_modified = stored_metadata.get(
                            'lastModifiedDateTime'
                        )
                        if stored_last_modified == last_modified_iso:
                            skipped_count += 1
                            logger.info(
                                'file_unchanged_skipping',
                                file_name=file_meta.name,
                                last_modified=last_modified_iso,
                            )
                            continue

                    # Download file from SharePoint
                    file_content, file_hash = await self.graph_client.download_file(
                        session, file_meta, headers
                    )

                    # Create document and job BEFORE uploading to S3
                    job_id, s3_key = await self._create_pending_upload_job(
                        file_meta,
                        file_hash,
                        selected_sharepoint_site_id,
                        organization_id,
                        parent_job_id,
                    )

                    if not job_id or not s3_key:
                        logger.error(
                            'skipping_s3_upload_job_creation_failed',
                            file_name=file_meta.name,
                            selected_sharepoint_site_id=selected_sharepoint_site_id,
                        )
                        continue

                    s3_metadata = (
                        {'sharepoint_last_modified': last_modified_iso}
                        if last_modified_iso
                        else None
                    )

                    success = await self._upload_to_s3(
                        file_content, s3_key, metadata=s3_metadata
                    )

                    if success:
                        uploaded_count += 1
                        logger.info(
                            'file_uploaded_to_s3',
                            file_name=file_meta.name,
                            s3_key=s3_key,
                            size=file_meta.size,
                            file_hash=file_hash,
                        )
                        await self._safe_update_job_status(job_id, 'COMPLETED')
                    else:
                        await self._safe_update_job_status(
                            job_id, 'FAILED', 'S3 upload failed'
                        )

                except TokenExpiredError:
                    logger.warning(
                        'token_expired_during_file_processing',
                        file_name=file_meta.name,
                        files_processed=uploaded_count,
                    )
                    raise
                except Exception as e:
                    logger.exception(
                        'file_upload_error',
                        file_name=file_meta.name,
                        error=str(e),
                    )
                    await self._safe_update_job_status(job_id, 'FAILED', str(e))

            return uploaded_count, skipped_count
