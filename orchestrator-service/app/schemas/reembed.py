"""
Pydantic schemas for document re-embed events from SQS.
"""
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
    sharepoint_site_id: str = Field(
        ..., alias='sharepointSiteId', description='SharePoint site ID'
    )

    class Config:
        populate_by_name = True
