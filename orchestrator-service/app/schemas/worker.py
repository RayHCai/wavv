"""
Pydantic schemas for Worker Service completion events.
These events are sent by the Worker Service after processing documents.
"""
from typing import Optional

from pydantic import BaseModel, Field


class WorkerCompletionMessage(BaseModel):
    """
    Message schema for worker completion events.

    Sent by Worker Service after document processing completes.
    """

    document_id: str = Field(..., alias='documentId', description='Document ID')
    ocr_s3_key: str = Field(
        ..., alias='ocrS3Key', description='S3 key for the OCR processed file'
    )
    sharepoint_site_id: Optional[str] = Field(
        None,
        alias='sharepointSiteId',
        description='SharePoint site ID if from SharePoint',
    )
    s3_key: str = Field(..., alias='s3Key', description='Original S3 object key')

    class Config:
        populate_by_name = True


class WorkerCompletionResult(BaseModel):
    """Result of processing a worker completion event."""

    success: bool
    document_id: str
    s3_key: str
    ocr_s3_key: str
    s3_deleted: bool = Field(False, description='Whether S3 file was deleted')
    error: Optional[str] = None
