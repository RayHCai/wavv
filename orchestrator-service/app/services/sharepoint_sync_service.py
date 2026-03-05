"""
SharePoint sync service for fetching files from Microsoft SharePoint.

Handles the full sync flow:
1. Fetch temporary access token from Core API
2. Fetch files from SharePoint using Microsoft Graph API
3. Upload files to S3
4. Retry token fetch if token becomes invalid
"""
import json
import time
from typing import Any, Dict, List, Optional, Tuple

import aioboto3
import aiohttp
import structlog
from pydantic import ValidationError

from app.core.config import settings
from app.schemas.sharepoint import (
    DriveItemsResponse,
    FileMetadata,
    SharePointTokenResponse,
    SyncResult,
)
from app.services.core_api_client import CoreAPIClient
from app.utils.hash import calculate_file_hash

logger = structlog.get_logger()

# HTTP status code constants
HTTP_OK = 200
HTTP_UNAUTHORIZED = 401
HTTP_NOT_FOUND = 404

# Retry configuration
MAX_TOKEN_RETRIES = 3


def _raise_token_expired_error() -> None:
    """Raise a TokenExpiredError for expired or invalid tokens."""
    msg = 'Access token expired during file download'
    raise TokenExpiredError(msg)


class SharePointSyncError(Exception):
    """Base exception for SharePoint sync errors."""


class TokenFetchError(SharePointSyncError):
    """Raised when fetching token from Core API fails."""


class TokenExpiredError(SharePointSyncError):
    """Raised when the access token is expired or invalid."""


class MicrosoftAPIError(SharePointSyncError):
    """Raised when Microsoft Graph API returns an error."""


class SharePointSyncService:
    """
    Service for syncing files from SharePoint to S3.
    Uses dependency injection for testability.
    """

    def __init__(self, http_session: Optional[aiohttp.ClientSession] = None):
        """
        Initialize SharePoint sync service.

        Args:
            http_session: Optional aiohttp session (for testing/reuse)
        """
        self.http_session = http_session
        self.s3_session = None
        self.core_api_client = CoreAPIClient()

    async def sync_user_files(
        self,
        user_id: str,
        site_id: str,
        selected_sharepoint_site_id: str,
        parent_job_id: Optional[str] = None,
    ) -> SyncResult:
        """
        Sync SharePoint files for a user from a specific site.

        Args:
            user_id: User ID
            site_id: Microsoft SharePoint site ID for Graph API
            selected_sharepoint_site_id: Database UUID for S3 path
            parent_job_id: Optional parent ServiceJob ID for tracking

        Returns:
            SyncResult with sync statistics
        """
        start_time = time.time()
        result = SyncResult(
            success=False,
            user_id=user_id,
            connection_id='',  # No longer using connection_id
        )

        try:
            logger.info(
                'sharepoint_sync_started',
                user_id=user_id,
                site_id=site_id,
            )

            # 1. Fetch access token from Core API
            access_token = await self._fetch_access_token_from_core_api(user_id)

            # 2. Fetch files from SharePoint with retry logic for token expiry
            try:
                files = await self._fetch_sharepoint_files(access_token, site_id)
            except TokenExpiredError:
                # Token expired, fetch new token and retry
                logger.warning(
                    'sharepoint_token_expired_retrying',
                    user_id=user_id,
                )
                access_token = await self._fetch_access_token_from_core_api(user_id)
                # TODO: Is this clean? -> Reduped
                files = await self._fetch_sharepoint_files(access_token, site_id)

            result.files_processed = len(files)

            logger.info('file', file_name=files[0])

            logger.info(
                'sharepoint_files_fetched',
                user_id=user_id,
                file_count=len(files),
            )

            # 3. Upload files to S3 with retry logic for token expiry
            uploaded = 0
            skipped = 0
            retry_count = 0

            while retry_count < MAX_TOKEN_RETRIES:
                try:
                    uploaded_batch, skipped_batch = await self._upload_files_to_s3(
                        files,
                        user_id,
                        access_token,
                        site_id,
                        selected_sharepoint_site_id,
                        parent_job_id,
                    )
                    uploaded += uploaded_batch
                    skipped += skipped_batch
                    break  # Success, exit retry loop
                except TokenExpiredError:
                    retry_count += 1
                    if retry_count >= MAX_TOKEN_RETRIES:
                        logger.exception(
                            'sharepoint_token_expired_max_retries',
                            user_id=user_id,
                            retry_count=retry_count,
                        )
                        raise

                    logger.warning(
                        'sharepoint_token_expired_during_upload_retrying',
                        user_id=user_id,
                        retry_count=retry_count,
                    )
                    access_token = await self._fetch_access_token_from_core_api(user_id)
                    # Continue with retry using updated token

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
            # Include the original cause if available
            cause_type = type(e.__cause__).__name__ if e.__cause__ else None
            logger.exception(
                'sharepoint_sync_token_fetch_failed',
                user_id=user_id,
                error=error_msg,
                cause_type=cause_type,
            )
            result.errors.append(error_msg)
            # This is a permanent error

        except Exception as e:
            error_msg = str(e)
            logger.exception(
                'sharepoint_sync_error',
                user_id=user_id,
                error=error_msg,
            )
            result.errors.append(error_msg)
            # Re-raise for retry
            raise

        finally:
            result.sync_duration_seconds = time.time() - start_time

        return result

    async def _fetch_access_token_from_core_api(self, user_id: str) -> str:
        """
        Fetch temporary SharePoint access token from Core API.

        Args:
            user_id: User ID to fetch token for

        Returns:
            Access token for SharePoint

        Raises:
            TokenFetchError: If fetching token fails
        """
        token_url = f'{settings.CORE_API_BASE_URL}api/v1/internal/auth/sharepoint-token'

        headers = {
            'Content-Type': 'application/json',
        }

        # Add service secret if configured
        if settings.CORE_API_SERVICE_SECRET:
            headers['Authorization'] = f'Bearer {settings.CORE_API_SERVICE_SECRET}'

        payload = {'userId': user_id}

        try:
            session = self.http_session or aiohttp.ClientSession()
            should_close = self.http_session is None

            try:
                async with session.post(
                    token_url,
                    json=payload,
                    headers=headers,
                    timeout=aiohttp.ClientTimeout(total=settings.CORE_API_TIMEOUT),
                ) as response:
                    if response.status == HTTP_OK:
                        response_data = await response.json()

                        token_response = SharePointTokenResponse(**response_data)
                        logger.info(
                            'sharepoint_token_fetched',
                            user_id=user_id,
                        )
                        return token_response.data.access_token

                    # Handle errors
                    error_text = await response.text()
                    logger.error(
                        'token_fetch_failed',
                        status=response.status,
                        user_id=user_id,
                        error=error_text,
                    )

                    msg = f'Failed to fetch SharePoint token: {response.status} - {error_text}'
                    raise TokenFetchError(msg)
            finally:
                if should_close:
                    await session.close()

        except TokenFetchError:
            raise
        except aiohttp.ClientError as e:
            logger.exception('token_fetch_network_error', user_id=user_id, error=str(e))
            msg = f'Network error during token fetch: {e!s}'
            raise TokenFetchError(msg) from e
        except ValidationError as e:
            # Pydantic validation failed - Core API response doesn't match expected schema
            error_details = e.errors() if hasattr(e, 'errors') else str(e)
            logger.exception(
                'token_fetch_validation_error',
                user_id=user_id,
                error=str(e),
                validation_errors=error_details,
            )
            msg = f'Token response validation failed: {error_details}'
            raise TokenFetchError(msg) from e
        except json.JSONDecodeError as e:
            # Response is not valid JSON
            logger.exception(
                'token_fetch_json_error',
                user_id=user_id,
                error=str(e),
                position=e.pos,
                doc_preview=e.doc[:200] if e.doc else None,
            )
            msg = f'Token response is not valid JSON: {e.msg} at position {e.pos}'
            raise TokenFetchError(msg) from e
        except Exception as e:
            # Catch-all with detailed exception info
            exception_type = type(e).__name__
            exception_module = type(e).__module__
            error_str = str(e) or '(empty error message)'
            logger.exception(
                'token_fetch_error',
                user_id=user_id,
                error=error_str,
                exception_type=exception_type,
                exception_module=exception_module,
            )
            msg = f'Token fetch error ({exception_type}): {error_str}'
            raise TokenFetchError(msg) from e

    async def _list_all_sites(self, access_token: str) -> List[dict]:
        """
        List all SharePoint sites the user has access to.

        Args:
            access_token: Microsoft Graph API access token

        Returns:
            List of site objects with id, name, and webUrl

        Raises:
            MicrosoftAPIError: If API call fails
        """
        endpoint = 'https://graph.microsoft.com/v1.0/sites?search=*'
        headers = {
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json',
        }

        sites = []
        next_link = endpoint

        try:
            session = self.http_session or aiohttp.ClientSession()
            should_close = self.http_session is None

            try:
                while next_link:
                    async with session.get(next_link, headers=headers) as response:
                        if response.status == HTTP_OK:
                            data = await response.json()
                            sites.extend(data.get('value', []))
                            next_link = data.get('@odata.nextLink')
                        elif response.status == HTTP_UNAUTHORIZED:
                            msg = 'Access token expired or invalid'
                            raise TokenExpiredError(msg)
                        else:
                            error_data = await response.json()
                            logger.error(
                                'list_sites_failed',
                                status=response.status,
                                error=error_data,
                            )
                            msg = f'Failed to list sites: {response.status}'
                            raise MicrosoftAPIError(msg)

                logger.info('sharepoint_sites_listed', count=len(sites))
                return sites

            finally:
                if should_close:
                    await session.close()

        except (TokenExpiredError, MicrosoftAPIError):
            raise
        except Exception as e:
            logger.exception('list_sites_error', error=str(e))
            msg = f'Error listing sites: {e!s}'
            raise MicrosoftAPIError(msg) from e

    async def _list_site_drives(self, access_token: str, site_id: str) -> List[dict]:
        """
        List all document libraries (drives) for a specific site.

        Args:
            access_token: Microsoft Graph API access token
            site_id: SharePoint site ID

        Returns:
            List of drive objects

        Raises:
            MicrosoftAPIError: If API call fails
        """
        endpoint = f'https://graph.microsoft.com/v1.0/sites/{site_id}/drives'
        headers = {
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json',
        }

        drives = []
        next_link = endpoint

        try:
            session = self.http_session or aiohttp.ClientSession()
            should_close = self.http_session is None

            try:
                while next_link:
                    async with session.get(next_link, headers=headers) as response:
                        if response.status == HTTP_OK:
                            data = await response.json()
                            drives.extend(data.get('value', []))
                            next_link = data.get('@odata.nextLink')
                        elif response.status == HTTP_UNAUTHORIZED:
                            msg = 'Access token expired or invalid'
                            raise TokenExpiredError(msg)
                        else:
                            error_data = await response.json()
                            logger.error(
                                'list_drives_failed',
                                status=response.status,
                                site_id=site_id,
                                error=error_data,
                            )
                            # Continue even if this site fails
                            return []

                logger.info('site_drives_listed', site_id=site_id, count=len(drives))
                return drives

            finally:
                if should_close:
                    await session.close()

        except TokenExpiredError:
            raise
        except Exception as e:
            logger.exception('list_drives_error', site_id=site_id, error=str(e))
            # Return empty list to continue with other sites
            return []

    async def _fetch_files_from_drive_recursive(
        self,
        access_token: str,
        site_id: str,
        drive_id: str,
        folder_path: str = 'root',
        current_path: str = '',
        max_files: int = 1000,
    ) -> List[FileMetadata]:
        """
        Recursively fetch all files from a drive/folder.

        Args:
            access_token: Microsoft Graph API access token
            site_id: SharePoint site ID
            drive_id: Drive ID
            folder_path: Current folder path (default 'root')
            current_path: Human-readable path for tracking
            max_files: Maximum number of files to fetch

        Returns:
            List of FileMetadata objects

        Raises:
            MicrosoftAPIError: If API call fails
        """
        endpoint = f'https://graph.microsoft.com/v1.0/sites/{site_id}/drives/{drive_id}/items/{folder_path}/children'
        headers = {
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json',
        }

        files: List[FileMetadata] = []
        folders_to_process = []

        try:
            session = self.http_session or aiohttp.ClientSession()
            should_close = self.http_session is None

            try:
                next_link: Optional[str] = endpoint
                while next_link and len(files) < max_files:
                    async with session.get(next_link, headers=headers) as response:
                        if response.status == HTTP_OK:
                            data = await response.json()
                            drive_response = DriveItemsResponse(**data)

                            for item in drive_response.value:
                                item_path = (
                                    f'{current_path}/{item.name}'
                                    if current_path
                                    else item.name
                                )

                                # If it's a file, add it to the list
                                if item.is_file and item.download_url:
                                    files.append(
                                        FileMetadata(
                                            item_id=item.id,
                                            name=item.name,
                                            path=item_path,
                                            size=item.size or 0,
                                            mime_type=(
                                                item.file.mime_type
                                                if item.file
                                                else None
                                            ),
                                            download_url=item.download_url,
                                            last_modified=item.last_modified_date_time,
                                            site_id=site_id,
                                            file_hash=None,
                                        )
                                    )

                                    if len(files) >= max_files:
                                        break

                                # If it's a folder, add to folders to process
                                elif item.is_folder:
                                    folders_to_process.append((item.id, item_path))

                            next_link = drive_response.next_link

                        elif response.status == HTTP_UNAUTHORIZED:
                            msg = 'Access token expired or invalid'
                            raise TokenExpiredError(msg)
                        elif response.status == HTTP_NOT_FOUND:
                            # Folder not found, skip
                            logger.warning(
                                'folder_not_found',
                                drive_id=drive_id,
                                folder_path=folder_path,
                            )
                            return files
                        else:
                            error_data = await response.json()
                            logger.error(
                                'fetch_drive_items_failed',
                                status=response.status,
                                drive_id=drive_id,
                                error=error_data,
                            )
                            # Return what we have so far
                            return files

                # Recursively process subfolders
                for folder_id, folder_path_str in folders_to_process:
                    if len(files) >= max_files:
                        break

                    subfolder_files = await self._fetch_files_from_drive_recursive(
                        access_token=access_token,
                        site_id=site_id,
                        drive_id=drive_id,
                        folder_path=folder_id,
                        current_path=folder_path_str,
                        max_files=max_files - len(files),
                    )
                    files.extend(subfolder_files)

                return files

            finally:
                if should_close:
                    await session.close()

        except (TokenExpiredError, MicrosoftAPIError):
            raise
        except Exception as e:
            logger.exception(
                'fetch_drive_files_error',
                drive_id=drive_id,
                folder_path=folder_path,
                error=str(e),
            )
            # Return what we have so far
            return files

    async def _fetch_sharepoint_files(
        self, access_token: str, site_id: str, max_files: int = 1000
    ) -> List[FileMetadata]:
        """
        Fetch files from a specific SharePoint site using Microsoft Graph API.

        Args:
            access_token: Microsoft Graph API access token
            site_id: Specific SharePoint site ID to fetch files from
            max_files: Maximum number of files to fetch from the site

        Returns:
            List of FileMetadata objects

        Raises:
            MicrosoftAPIError: If API call fails
            TokenExpiredError: If access token is expired
        """
        files: List[FileMetadata] = []

        try:
            # Fetch files from the specific site
            logger.info('fetching_files_from_specific_site', site_id=site_id)

            # Get all drives (document libraries) for this site
            drives = await self._list_site_drives(access_token, site_id)

            # Process each drive
            for drive in drives:
                if len(files) >= max_files:
                    break

                drive_id = drive['id']
                drive_name = drive.get('name', drive_id)

                logger.info(
                    'processing_drive',
                    site_id=site_id,
                    drive_id=drive_id,
                    drive_name=drive_name,
                )

                # Recursively fetch all files from this drive
                drive_files = await self._fetch_files_from_drive_recursive(
                    access_token=access_token,
                    site_id=site_id,
                    drive_id=drive_id,
                    folder_path='root',
                    current_path=f'{site_id}/{drive_name}',
                    max_files=max_files - len(files),
                )

                files.extend(drive_files)

                logger.info(
                    'drive_processed',
                    site_id=site_id,
                    drive_id=drive_id,
                    files_found=len(drive_files),
                )

        except (TokenExpiredError, MicrosoftAPIError):
            raise
        except Exception as e:
            logger.exception('fetch_files_error', site_id=site_id, error=str(e))
            msg = f'Error fetching files from site {site_id}: {e!s}'
            raise MicrosoftAPIError(msg) from e
        else:
            logger.info(
                'sharepoint_files_listed',
                count=len(files),
                site_id=site_id,
            )
            return files

    async def _upload_files_to_s3(
        self,
        files: List[FileMetadata],
        _user_id: str,
        access_token: str,
        _site_id: str,
        selected_sharepoint_site_id: str,
        parent_job_id: Optional[str] = None,
    ) -> Tuple[int, int]:
        """
        Upload files to S3 with streaming to avoid memory issues.

        Skips files whose ``lastModifiedDateTime`` has not changed since the
        previous sync (compared via S3 custom metadata).

        Args:
            files: List of file metadata
            _user_id: User ID (deprecated, kept for backward compatibility)
            access_token: Access token for downloading files
            _site_id: Microsoft SharePoint site ID for Graph API
            selected_sharepoint_site_id: Database UUID for S3 path
            parent_job_id: Optional parent ServiceJob ID for tracking

        Returns:
            Tuple of (uploaded_count, skipped_count)
        """
        uploaded_count = 0
        skipped_count = 0
        headers = {'Authorization': f'Bearer {access_token}'}

        # Create S3 session if needed
        self._ensure_s3_session()

        # Fetch organization ID once for all files to avoid repeated API calls
        organization_id = await self._get_organization_id(selected_sharepoint_site_id)
        if not organization_id:
            logger.error(
                'cannot_upload_files_no_organization_id',
                selected_sharepoint_site_id=selected_sharepoint_site_id,
            )
            return 0, 0

        session = self.http_session or aiohttp.ClientSession()
        should_close_http = self.http_session is None

        try:
            for file_meta in files:
                job_id = None
                try:
                    # Define S3 key (needed for both skip check and upload)
                    s3_key = (
                        f'sharepoint/{selected_sharepoint_site_id}/{file_meta.path}'
                    )

                    # Check if the file is unchanged since last sync
                    last_modified_iso = (
                        file_meta.last_modified.isoformat()
                        if file_meta.last_modified
                        else None
                    )
                    if await self._is_file_unchanged(s3_key, last_modified_iso):
                        skipped_count += 1
                        logger.info(
                            'file_unchanged_skipping',
                            file_name=file_meta.name,
                            s3_key=s3_key,
                            last_modified=last_modified_iso,
                        )
                        continue

                    # Download file from SharePoint
                    file_content, file_hash = await self._download_file_from_sharepoint(
                        session, file_meta, headers
                    )

                    # Create document and job BEFORE uploading to S3
                    job_id = await self._create_pending_upload_job(
                        file_meta,
                        s3_key,
                        file_hash,
                        selected_sharepoint_site_id,
                        organization_id,
                        parent_job_id,
                    )

                    # Skip upload if job creation failed
                    if not job_id:
                        logger.error(
                            'skipping_s3_upload_job_creation_failed',
                            file_name=file_meta.name,
                            s3_key=s3_key,
                            selected_sharepoint_site_id=selected_sharepoint_site_id,
                        )
                        continue

                    # Upload to S3 with lastModified metadata for future skip checks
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
                        # Mark upload job as COMPLETED — the upload phase is
                        # done. This is safe because the UPLOADING phase's
                        # COMPLETED status no longer transitions the document
                        # (the PROCESSING child job handles UPLOADING →
                        # PROCESSING via its IN_PROGRESS status).
                        await self._safe_update_job_status(job_id, 'COMPLETED')
                    else:
                        await self._safe_update_job_status(
                            job_id, 'FAILED', 'S3 upload failed'
                        )

                except TokenExpiredError:
                    # Token expired - propagate to trigger retry with fresh token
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
                    # Continue with next file

            return uploaded_count, skipped_count

        finally:
            if should_close_http:
                await session.close()

    def _ensure_s3_session(self) -> None:
        """Create S3 session if it doesn't exist."""
        if not self.s3_session:
            self.s3_session = aioboto3.Session(
                region_name=settings.AWS_REGION,
            )

    async def _download_file_from_sharepoint(
        self,
        session: aiohttp.ClientSession,
        file_meta: FileMetadata,
        headers: dict,
    ) -> Tuple[bytes, str]:
        """
        Download a file from SharePoint.

        Args:
            session: HTTP session
            file_meta: File metadata
            headers: Authorization headers

        Returns:
            Tuple of (file_content, file_hash)

        Raises:
            TokenExpiredError: If token is expired
        """
        async with session.get(file_meta.download_url, headers=headers) as response:
            if response.status == HTTP_UNAUTHORIZED:
                logger.warning(
                    'file_download_token_expired',
                    file_name=file_meta.name,
                )
                _raise_token_expired_error()

            if response.status != HTTP_OK:
                logger.error(
                    'file_download_failed',
                    file_name=file_meta.name,
                    status=response.status,
                )
                msg = f'Failed to download file: {response.status}'
                raise MicrosoftAPIError(msg)

            file_content = await response.read()

        file_hash = calculate_file_hash(file_content)
        return file_content, file_hash

    async def _get_organization_id(
        self, selected_sharepoint_site_id: str
    ) -> Optional[str]:
        """
        Get organization ID for a SharePoint site.

        Args:
            selected_sharepoint_site_id: Database UUID for SharePoint site

        Returns:
            Organization ID if found, None otherwise
        """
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
        s3_key: str,
        file_hash: str,
        selected_sharepoint_site_id: str,
        organization_id: str,
        parent_job_id: Optional[str],
    ) -> Optional[str]:
        """
        Create document and pending upload job atomically BEFORE uploading to S3.
        Uses the atomic Core API endpoint to ensure both are created together.

        Args:
            file_meta: File metadata
            s3_key: S3 object key
            file_hash: SHA256 hash of file
            selected_sharepoint_site_id: Database UUID for SharePoint site
            organization_id: Organization ID for the SharePoint site
            parent_job_id: Optional parent job ID

        Returns:
            Job ID if created, None otherwise
        """
        if not parent_job_id:
            return None

        try:
            # Use atomic endpoint to create document and job together
            response = await self.core_api_client.post(
                endpoint='/api/v1/internal/documents/create-with-job',
                data={
                    # Document data
                    'filename': s3_key.split('/')[-1],
                    'originalName': file_meta.name,
                    'filesize': file_meta.size,
                    'mimeType': file_meta.mime_type or 'application/octet-stream',
                    'fileHash': file_hash,
                    's3Key': s3_key,
                    's3Bucket': settings.S3_UPLOAD_BUCKET,
                    's3Region': settings.AWS_REGION,
                    'sharepointSiteId': selected_sharepoint_site_id,
                    'organizationId': organization_id,
                    'source': 'SHAREPOINT_SYNC',
                    'metadata': {
                        'source': 'sharepoint',
                        'uploadedAt': time.time(),
                        'lastModifiedDateTime': file_meta.last_modified.isoformat()
                        if file_meta.last_modified
                        else None,
                    },
                    # Job data
                    'parentJobId': parent_job_id,
                    'jobStatus': 'PENDING',
                    'jobName': f'Upload: {file_meta.name}',
                    'description': 'Uploading document to temporary S3 storage',
                },
            )

            if response.get('success'):
                job_id = response.get('data', {}).get('jobId')
                document_id = response.get('data', {}).get('documentId')

                logger.info(
                    'document_and_job_created_atomically',
                    file_name=file_meta.name,
                    job_id=job_id,
                    document_id=document_id,
                )

                return job_id

        except Exception as e:
            logger.exception(
                'atomic_job_creation_failed',
                file_name=file_meta.name,
                s3_key=s3_key,
                error=str(e),
            )
            # Don't fail the upload if job creation fails
            return None

        return None

    async def _safe_update_job_status(
        self,
        job_id: Optional[str],
        status: str,
        error_message: Optional[str] = None,
    ) -> None:
        """
        Safely update job status, handling errors gracefully.

        Args:
            job_id: Job ID to update (None is safely handled)
            status: New status (COMPLETED, FAILED, etc.)
            error_message: Optional error message for failed jobs
        """
        if not job_id:
            return

        try:
            await self._update_job_status(job_id, status, error_message)
        except Exception as update_error:
            logger.exception(
                'job_status_update_failed',
                job_id=job_id,
                error=str(update_error),
            )

    async def _update_job_status(
        self,
        job_id: str,
        status: str,
        error_message: Optional[str] = None,
    ) -> None:
        """
        Update job status in Core API.

        Args:
            job_id: Job ID to update
            status: New status (COMPLETED, FAILED, etc.)
            error_message: Optional error message for failed jobs
        """
        try:
            payload: Dict[str, Any] = {'status': status}
            if status == 'FAILED' and error_message:
                payload['failureReason'] = 'SHAREPOINT_UPLOAD_ERROR'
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
            # Don't fail the upload if status update fails
            raise

    async def _is_file_unchanged(
        self,
        s3_key: str,
        last_modified: Optional[str],
    ) -> bool:
        """
        Check if a file already exists in S3 with the same lastModifiedDateTime.

        Does a HEAD request on S3 and compares the stored
        ``sharepoint_last_modified`` custom metadata with the current value
        from the SharePoint Graph API.

        Args:
            s3_key: S3 object key
            last_modified: ISO-formatted lastModifiedDateTime from SharePoint

        Returns:
            True if the file exists and is unchanged, False otherwise
        """
        if not last_modified or self.s3_session is None:
            return False

        try:
            async with self.s3_session.client('s3') as s3:
                response = await s3.head_object(
                    Bucket=settings.S3_UPLOAD_BUCKET,
                    Key=s3_key,
                )
                stored_last_modified = response.get('Metadata', {}).get(
                    'sharepoint_last_modified'
                )
                return stored_last_modified == last_modified
        except Exception:
            # Object doesn't exist or other error — treat as changed
            return False

    async def _upload_to_s3(
        self,
        file_content: bytes,
        s3_key: str,
        metadata: Optional[Dict[str, str]] = None,
    ) -> bool:
        """
        Upload file content to S3.

        Args:
            file_content: File bytes
            s3_key: S3 object key
            metadata: Optional custom metadata to store with the object

        Returns:
            True if successful, False otherwise
        """
        if self.s3_session is None:
            logger.error('s3_session_not_initialized', s3_key=s3_key)
            return False

        try:
            put_kwargs: Dict[str, Any] = {
                'Bucket': settings.S3_UPLOAD_BUCKET,
                'Key': s3_key,
                'Body': file_content,
            }
            if metadata:
                put_kwargs['Metadata'] = metadata

            async with self.s3_session.client('s3') as s3:
                await s3.put_object(**put_kwargs)
        except Exception as e:
            logger.exception(
                's3_upload_error',
                s3_key=s3_key,
                error=str(e),
            )
            return False
        else:
            return True
