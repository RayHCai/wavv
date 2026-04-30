"""Client for Microsoft Graph API interactions used by SharePoint sync.

Handles HTTP session management, pagination, drive/folder traversal,
and file downloads from SharePoint via the Microsoft Graph API.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import aiohttp
import structlog

from app.core.config import settings
from app.core.constants import (
    GRAPH_API_BASE_URL,
    HTTP_NOT_FOUND,
    HTTP_OK,
    HTTP_UNAUTHORIZED,
)
from app.schemas.sharepoint import DriveItemsResponse, FileMetadata
from app.utils.hash import calculate_file_hash

logger = structlog.get_logger()


class TokenExpiredError(Exception):
    """Raised when the access token is expired or invalid."""


class MicrosoftAPIError(Exception):
    """Raised when Microsoft Graph API returns an error."""


class SharePointGraphClient:
    """Client for interacting with Microsoft Graph API for SharePoint data."""

    def __init__(self, http_session: aiohttp.ClientSession | None = None) -> None:
        self._http_session = http_session

    @asynccontextmanager
    async def _get_http_session(self) -> AsyncIterator[aiohttp.ClientSession]:
        """Yield the injected HTTP session or a temporary one that is closed on exit."""
        if self._http_session:
            yield self._http_session
        else:
            session = aiohttp.ClientSession()
            try:
                yield session
            finally:
                await session.close()

    @staticmethod
    def _check_response_auth(response: aiohttp.ClientResponse) -> None:
        """Raise ``TokenExpiredError`` if the response indicates an expired token."""
        if response.status == HTTP_UNAUTHORIZED:
            msg = 'Access token expired or invalid'
            raise TokenExpiredError(msg)

    # ------------------------------------------------------------------
    # Graph API pagination
    # ------------------------------------------------------------------

    async def _paginate_graph_api(
        self,
        endpoint: str,
        access_token: str,
        error_label: str,
        **log_context,
    ) -> list[dict]:
        """Paginate a Microsoft Graph API endpoint using @odata.nextLink."""
        headers = {
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json',
        }

        results: list[dict] = []
        next_link: str | None = endpoint
        fail_event = f'{error_label}_failed'

        async with self._get_http_session() as session:
            while next_link:
                async with session.get(next_link, headers=headers) as response:
                    if response.status == HTTP_OK:
                        data = await response.json()
                        results.extend(data.get('value', []))
                        next_link = data.get('@odata.nextLink')
                    else:
                        self._check_response_auth(response)
                        error_data = await response.json()
                        logger.error(
                            fail_event,
                            status=response.status,
                            error=error_data,
                            **log_context,
                        )
                        msg = f'{error_label} failed: {response.status}'
                        raise MicrosoftAPIError(msg)

            return results

    # ------------------------------------------------------------------
    # Drive / folder traversal
    # ------------------------------------------------------------------

    async def list_site_drives(self, access_token: str, site_id: str) -> list[dict]:
        """List all document libraries (drives) for a specific site."""
        try:
            drives = await self._paginate_graph_api(
                f'{GRAPH_API_BASE_URL}/sites/{site_id}/drives',
                access_token,
                'list_drives',
                site_id=site_id,
            )
        except TokenExpiredError:
            raise
        except Exception as e:
            logger.exception('list_drives_error', site_id=site_id, error=str(e))
            return []
        else:
            logger.info('site_drives_listed', site_id=site_id, count=len(drives))
            return drives

    async def _handle_drive_items_error(
        self,
        response: aiohttp.ClientResponse,
        drive_id: str,
        folder_path: str,
    ) -> None:
        """Handle non-OK response from drive items API."""
        self._check_response_auth(response)
        if response.status == HTTP_NOT_FOUND:
            logger.warning(
                'folder_not_found',
                drive_id=drive_id,
                folder_path=folder_path,
            )
            return
        error_data = await response.json()
        logger.error(
            'fetch_drive_items_failed',
            status=response.status,
            drive_id=drive_id,
            error=error_data,
        )

    async def fetch_files_from_drive_recursive(
        self,
        access_token: str,
        site_id: str,
        drive_id: str,
        folder_path: str = 'root',
        current_path: str = '',
        max_files: int = settings.SHAREPOINT_MAX_FILES,
    ) -> list[FileMetadata]:
        """Recursively fetch all files from a drive/folder."""
        endpoint = f'{GRAPH_API_BASE_URL}/sites/{site_id}/drives/{drive_id}/items/{folder_path}/children'
        headers = {
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json',
        }

        files: list[FileMetadata] = []
        folders_to_process = []

        try:
            async with self._get_http_session() as session:
                next_link: str | None = endpoint
                while next_link and len(files) < max_files:
                    async with session.get(next_link, headers=headers) as response:
                        if response.status != HTTP_OK:
                            await self._handle_drive_items_error(
                                response, drive_id, folder_path
                            )
                            return files

                        data = await response.json()
                        drive_response = DriveItemsResponse(**data)

                        for item in drive_response.value:
                            item_path = (
                                f'{current_path}/{item.name}'
                                if current_path
                                else item.name
                            )

                            if item.is_file and item.download_url:
                                files.append(
                                    FileMetadata(
                                        item_id=item.id,
                                        name=item.name,
                                        path=item_path,
                                        size=item.size or 0,
                                        mime_type=(
                                            item.file.mime_type if item.file else None
                                        ),
                                        download_url=item.download_url,
                                        last_modified=item.last_modified_date_time,
                                        site_id=site_id,
                                        file_hash=None,
                                        web_url=item.web_url,
                                    )
                                )
                                if len(files) >= max_files:
                                    break

                            elif item.is_folder:
                                folders_to_process.append((item.id, item_path))

                        next_link = drive_response.next_link

                for folder_id, folder_path_str in folders_to_process:
                    if len(files) >= max_files:
                        break

                    subfolder_files = await self.fetch_files_from_drive_recursive(
                        access_token=access_token,
                        site_id=site_id,
                        drive_id=drive_id,
                        folder_path=folder_id,
                        current_path=folder_path_str,
                        max_files=max_files - len(files),
                    )
                    files.extend(subfolder_files)

                return files

        except (TokenExpiredError, MicrosoftAPIError):
            raise
        except Exception as e:
            logger.exception(
                'fetch_drive_files_error',
                drive_id=drive_id,
                folder_path=folder_path,
                error=str(e),
            )
            return files

    async def fetch_sharepoint_files(
        self,
        access_token: str,
        site_id: str,
        max_files: int = settings.SHAREPOINT_MAX_FILES,
    ) -> list[FileMetadata]:
        """Fetch all files from a specific SharePoint site."""
        files: list[FileMetadata] = []

        try:
            logger.info('fetching_files_from_specific_site', site_id=site_id)

            drives = await self.list_site_drives(access_token, site_id)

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

                drive_files = await self.fetch_files_from_drive_recursive(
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

    # ------------------------------------------------------------------
    # File download
    # ------------------------------------------------------------------

    async def download_file(
        self,
        session: aiohttp.ClientSession,
        file_meta: FileMetadata,
        headers: dict,
    ) -> tuple[bytes, str]:
        """Download a file from SharePoint and compute its hash.

        Returns:
            Tuple of (file_content, file_hash)

        Raises:
            TokenExpiredError: If token is expired
            MicrosoftAPIError: If download fails
        """
        async with session.get(file_meta.download_url, headers=headers) as response:
            self._check_response_auth(response)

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
