"""
Pydantic schemas for document re-process events from SQS.
"""
from typing import Optional

from pydantic import BaseModel, Field


class ReprocessDocumentMessage(BaseModel):
    """
    Message schema for document re-process events.
    Published to SQS when a user requests to re-process a document with Docling.
    """

    document_id: str = Field(
        ..., alias='documentId', description='Unique document ID (UUID)'
    )
    document_key: str = Field(
        ..., alias='documentKey', description='S3 key of the original document'
    )
    document_url: str = Field(
        ...,
        alias='documentUrl',
        description='Signed URL to download the original document',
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

    class Config:
        populate_by_name = True
