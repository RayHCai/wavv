"""
Pydantic schemas for task submissions and results.
"""

from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field


class TaskStatus(StrEnum):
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
    parent_job_id: str | None = Field(
        None, description='Parent ServiceJob ID for tracking'
    )
    child_job_id: str | None = Field(
        None, description='Child ServiceJob ID for status updates'
    )
    document_id: str | None = Field(None, description='Document ID for job creation')
    organization_id: str | None = Field(
        None, description='Organization ID for job creation'
    )
    filename: str | None = Field(None, description='Filename for job description')


class DocumentEmbedRequest(BaseModel):
    """Request schema for document embedding tasks."""

    document_id: str = Field(
        ..., description='Unique parent document identifier (UUID)'
    )
    document_key: str = Field(..., description='Unique document identifier (S3 key)')
    document_url: str = Field(..., description='URL to the document')
    embedding_options: dict[str, Any] = Field(
        default_factory=dict, description='Document embedding options'
    )
    parent_job_id: str | None = Field(
        None, description='Parent ServiceJob ID for tracking'
    )
    child_job_id: str | None = Field(
        None, description='Child ServiceJob ID for status updates'
    )
    organization_id: str = Field(..., description='Organization ID (used as tenant)')
    sharepoint_site_id: str | None = Field(
        None,
        description='SharePoint site ID (optional, not all documents are from SharePoint)',
    )
    filename: str | None = Field(None, description='Filename for job description')
    resume: bool = Field(
        default=False,
        description='If true, skip chunks already in Weaviate instead of re-embedding everything',
    )


class ChatRequest(BaseModel):
    """Request schema for chat processing tasks."""

    message_id: str = Field(..., description='Unique chat message ID')
    conversation_id: str = Field(..., description='Conversation ID')
    user_id: str | None = Field(
        None, description='User identifier (None for agent-initiated chats)'
    )
    agent_task_id: str | None = Field(
        None, description='Agent task ID (set for agent-initiated chats)'
    )
    message: str = Field(..., description='Chat message content')
    organization_id: str = Field(..., description='Organization ID (used as tenant)')
    created_at: str = Field(..., description='Message creation timestamp (ISO format)')
    external_search_enabled: bool = Field(
        default=False,
        description='Whether to use external sources to supplement response',
    )


class ChunkDetail(BaseModel):
    """Schema for individual chunk details."""

    chunk_id: str = Field(..., description='Unique chunk identifier')
    document_id: str = Field(..., description='Parent document identifier')
    content: str = Field(..., description='Chunk text content')
    page_number: int | None = Field(None, description='Page number in source document')
    section_header: str | None = Field(None, description='Section header')
    doc_type: str = Field(..., description='Document type')
    tax_year: int = Field(..., description='Tax year')
    parent_id: str | None = Field(None, description='Parent chunk ID')
    sibling_index: int | None = Field(
        None, description='Position of this chunk among siblings (0-indexed)'
    )
    total_siblings: int | None = Field(
        None, description='Total number of sibling chunks'
    )
    sharepoint_site_id: str | None = Field(
        None, description='SharePoint site ID where the chunk was found'
    )


class ChunksRequest(BaseModel):
    """Request schema for retrieving chunk details."""

    chunk_ids: list[str] = Field(..., description='List of chunk IDs to retrieve')
    organization_id: str = Field(..., description='Organization ID (used as tenant)')


class ChunksResponse(BaseModel):
    """Response schema for chunk retrieval."""

    chunks: list[ChunkDetail] = Field(..., description='List of chunk details')
    not_found: list[str] = Field(
        default_factory=list, description='List of chunk IDs that were not found'
    )
