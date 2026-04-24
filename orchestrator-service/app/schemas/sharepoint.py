"""
Pydantic schemas for SharePoint sync messages and Microsoft Graph API responses.
"""

from datetime import datetime

from pydantic import BaseModel, Field


class UserData(BaseModel):
    """User information from the SQS message."""

    clerk_id: str = Field(..., alias='clerkId', description='Clerk user ID')
    user_id: str = Field(..., alias='userId', description='System user ID')

    class Config:
        populate_by_name = True


class SharePointSyncMessage(BaseModel):
    """
    Message schema for SharePoint sync requests from Core API.
    Published to SQS when a user connects SharePoint for the first time.
    """

    user: UserData = Field(..., description='User information')
    site_id: str = Field(
        ..., alias='siteId', description='Microsoft SharePoint site ID for Graph API'
    )
    selected_sharepoint_site_id: str = Field(
        ...,
        alias='selectedSharePointSiteId',
        description='Database UUID of SelectedSharePointSite record (for S3 path)',
    )
    parent_job_id: str | None = Field(
        None,
        alias='parentJobId',
        description='Parent ServiceJob ID for tracking ingestion progress',
    )

    class Config:
        populate_by_name = True


class SharePointTokenData(BaseModel):
    """Token data from Core API SharePoint token endpoint."""

    access_token: str = Field(
        ..., alias='accessToken', description='Temporary SharePoint access token'
    )
    expires_in: int = Field(
        ..., alias='expiresIn', description='Token expiration time in seconds'
    )

    class Config:
        populate_by_name = True


class SharePointTokenMeta(BaseModel):
    """Metadata from Core API SharePoint token endpoint."""

    timestamp: str = Field(..., description='Response timestamp')
    path: str = Field(..., description='API endpoint path')
    method: str = Field(..., description='HTTP method')


class SharePointTokenResponse(BaseModel):
    """Response from Core API SharePoint token endpoint."""

    success: bool = Field(..., description='Whether the request was successful')
    data: SharePointTokenData = Field(..., description='Token data')
    meta: SharePointTokenMeta = Field(..., description='Response metadata')


class AccessTokenResponse(BaseModel):
    """Microsoft OAuth2 access token response."""

    access_token: str
    token_type: str
    expires_in: int
    scope: str | None = None
    refresh_token: str | None = None


class DriveItemIdentity(BaseModel):
    """Identity of a user or application."""

    id: str | None = None
    display_name: str | None = Field(None, alias='displayName')

    class Config:
        populate_by_name = True


class DriveItemUser(BaseModel):
    """User information for drive items."""

    email: str | None = None
    id: str | None = None
    display_name: str | None = Field(None, alias='displayName')

    class Config:
        populate_by_name = True


class DriveItemCreatedBy(BaseModel):
    """Created by information."""

    user: DriveItemUser | None = None

    class Config:
        populate_by_name = True


class DriveItemFile(BaseModel):
    """File-specific information."""

    mime_type: str | None = Field(None, alias='mimeType')
    hashes: dict | None = None

    class Config:
        populate_by_name = True


class DriveItemFolder(BaseModel):
    """Folder-specific information."""

    child_count: int | None = Field(None, alias='childCount')

    class Config:
        populate_by_name = True


class DriveItem(BaseModel):
    """
    Microsoft Graph API DriveItem representation.
    Represents a file or folder in SharePoint/OneDrive.
    """

    id: str
    name: str
    created_date_time: datetime | None = Field(None, alias='createdDateTime')
    last_modified_date_time: datetime | None = Field(None, alias='lastModifiedDateTime')
    size: int | None = None
    web_url: str | None = Field(None, alias='webUrl')
    created_by: DriveItemCreatedBy | None = Field(None, alias='createdBy')
    last_modified_by: DriveItemCreatedBy | None = Field(None, alias='lastModifiedBy')

    # File or folder specific
    file: DriveItemFile | None = None
    folder: DriveItemFolder | None = None

    # Download URL (only for files)
    download_url: str | None = Field(None, alias='@microsoft.graph.downloadUrl')

    class Config:
        populate_by_name = True

    @property
    def is_file(self) -> bool:
        """Check if this is a file (not a folder)."""
        return self.file is not None

    @property
    def is_folder(self) -> bool:
        """Check if this is a folder."""
        return self.folder is not None


class DriveItemsResponse(BaseModel):
    """Response from Microsoft Graph API list drive items endpoint."""

    value: list[DriveItem]
    next_link: str | None = Field(None, alias='@odata.nextLink')

    class Config:
        populate_by_name = True


class SyncResult(BaseModel):
    """Result of a SharePoint sync operation."""

    success: bool
    user_id: str
    connection_id: str
    files_processed: int = 0
    files_uploaded: int = 0
    files_skipped: int = 0
    errors: list[str] = []
    sync_duration_seconds: float | None = None


class FileMetadata(BaseModel):
    """Metadata for a file to be uploaded to S3."""

    item_id: str
    name: str
    path: str
    size: int
    mime_type: str | None = None
    download_url: str
    last_modified: datetime | None = None
    site_id: str | None = Field(default=None, description='SharePoint site ID')
    file_hash: str | None = Field(
        default=None, description='SHA256 hash of file content'
    )
    web_url: str | None = Field(
        default=None, description='SharePoint browser URL for the file'
    )
