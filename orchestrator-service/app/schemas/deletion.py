"""
Pydantic schemas for document deletion events from SQS.
"""
from typing import Optional

from pydantic import BaseModel, Field


class DeleteDocumentMessage(BaseModel):
    """
    Message schema for document deletion events.
    Published to SQS when a user requests to delete a document.
    """

    document_id: str = Field(
        ..., alias='documentId', description='Unique document ID (UUID)'
    )
    organization_id: Optional[str] = Field(
        None, alias='organizationId', description='Organization ID'
    )
    s3_key: Optional[str] = Field(
        None, alias='s3Key', description='S3 key of the original document file'
    )
    ocr_s3_key: Optional[str] = Field(
        None, alias='ocrS3Key', description='S3 key of the processed OCR JSON file'
    )

    class Config:
        populate_by_name = True
