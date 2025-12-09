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

    task_id: str = Field(..., description='Unique task ID from worker service')
    document_key: str = Field(
        ..., description='S3 object key of the processed document'
    )
    source: str = Field(
        ..., description='Document source type (e.g., "sharepoint", "user_upload")'
    )
    status: str = Field(
        ..., description='Processing status: "success", "failed", "partial"'
    )
    user_id: Optional[str] = Field(None, description='User ID if available')
    error_message: Optional[str] = Field(
        None, description='Error message if status is "failed"'
    )

    # Processing metadata
    chunks_created: Optional[int] = Field(None, description='Number of chunks created')
    processing_duration_seconds: Optional[float] = Field(
        None, description='Processing duration in seconds'
    )


class WorkerCompletionResult(BaseModel):
    """Result of processing a worker completion event."""

    success: bool
    task_id: str
    document_key: str
    s3_deleted: bool = Field(False, description='Whether S3 file was deleted')
    error: Optional[str] = None
