"""
Pydantic schemas for document re-embed events from SQS.
"""
from typing import Optional

from pydantic import BaseModel, Field


class ReembedDocumentMessage(BaseModel):
    """
    Message schema for document re-embed events.
    Published to SQS when a user requests to re-embed a document.
    """

    document_id: str = Field(
        ..., alias='documentId', description='Unique document ID (UUID)'
    )
    document_key: str = Field(
        ..., alias='documentKey', description='S3 key of the OCR document'
    )
    document_url: str = Field(
        ..., alias='documentUrl', description='Signed URL to download the OCR document'
    )
    sharepoint_site_id: Optional[str] = Field(
        None, alias='sharepointSiteId', description='SharePoint site ID'
    )

    # Job tracking fields (optional for backward compatibility)
    parent_job_id: Optional[str] = Field(
        None, alias='parentJobId', description='Parent ServiceJob ID'
    )
    child_job_id: Optional[str] = Field(
        None, alias='childJobId', description='Child ServiceJob ID'
    )

    # Document metadata (optional for backward compatibility)
    organization_id: Optional[str] = Field(
        None, alias='organizationId', description='Organization ID'
    )
    filename: Optional[str] = Field(None, description='Document filename')
    resume: bool = Field(
        default=False,
        description='If true, skip chunks already in Weaviate instead of re-embedding everything',
    )

    class Config:
        populate_by_name = True
