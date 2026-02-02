"""
Pydantic schemas for document re-process events from SQS.
"""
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

    class Config:
        populate_by_name = True
