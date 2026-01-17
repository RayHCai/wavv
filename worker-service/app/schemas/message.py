"""
Pydantic schemas for task submissions and results.
"""
from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class TaskStatus(str, Enum):
    """Celery task status enumeration."""

    PENDING = 'PENDING'
    STARTED = 'STARTED'
    SUCCESS = 'SUCCESS'
    FAILURE = 'FAILURE'
    RETRY = 'RETRY'
    REVOKED = 'REVOKED'


class TaskSubmissionRequest(BaseModel):
    """Request schema for submitting a task."""

    task_type: str = Field(..., description='Type of task to execute')
    parameters: dict[str, Any] = Field(
        default_factory=dict, description='Task-specific parameters'
    )
    priority: int = Field(default=5, ge=0, le=10, description='Task priority (0-10)')


class TaskSubmissionResponse(BaseModel):
    """Response schema for task submission."""

    task_id: str = Field(..., description='Unique task identifier')
    status: TaskStatus = Field(..., description='Current task status')
    message: str = Field(default='Task submitted successfully')


class TaskStatusResponse(BaseModel):
    """Response schema for task status query."""

    task_id: str = Field(..., description='Unique task identifier')
    status: TaskStatus = Field(..., description='Current task status')
    result: Any | None = Field(None, description='Task result if completed')
    error: str | None = Field(None, description='Error message if failed')
    traceback: str | None = Field(None, description='Error traceback if failed')
    created_at: datetime | None = Field(None, description='Task creation timestamp')
    started_at: datetime | None = Field(None, description='Task start timestamp')
    completed_at: datetime | None = Field(None, description='Task completion timestamp')


class DocumentProcessingRequest(BaseModel):
    """Request schema for document processing tasks."""

    document_key: str = Field(..., description='Unique document identifier (S3 key)')
    document_url: str = Field(..., description='URL to the document')
    processing_options: dict[str, Any] = Field(
        default_factory=dict, description='Document processing options'
    )


class DocumentEmbedRequest(BaseModel):
    """Request schema for document embedding tasks."""

    document_id: str = Field(
        ..., description='Unique parent document identifier (UUID)'
    )
    document_key: str = Field(..., description='Unique document identifier (S3 key)')
    document_url: str = Field(..., description='URL to the document')
    sharepoint_site_id: str = Field(..., description='Unique Sharepoint ID')
    embedding_options: dict[str, Any] = Field(
        default_factory=dict, description='Document embedding options'
    )


class ChatRequest(BaseModel):
    """Request schema for chat processing tasks."""

    chat_id: str = Field(..., description='Unique chat identifier')
    user_id: str = Field(..., description='User identifier')
    message: str = Field(..., description='Chat message content')
    sharepoint_site_ids: list[str] = Field(
        ..., description='List of SharePoint site IDs'
    )
    created_at: str = Field(..., description='Message creation timestamp (ISO format)')
