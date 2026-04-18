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
    original_filename: str | None = Field(
        None,
        description='Original filename of the uploaded document, stored in embedding metadata',
    )
    resume: bool = Field(
        default=False,
        description='If true, skip chunks already in Weaviate instead of re-embedding everything',
    )


class DocumentMetadataRequest(BaseModel):
    """Request schema for document metadata extraction tasks."""

    document_id: str = Field(
        ..., description='Unique parent document identifier (UUID)'
    )
    document_key: str = Field(..., description='Unique document identifier (S3 key)')
    document_url: str = Field(..., description='URL to the document')
    parent_job_id: str | None = Field(
        None, description='Parent ServiceJob ID for tracking'
    )
    child_job_id: str | None = Field(
        None, description='Child ServiceJob ID for status updates'
    )
    organization_id: str = Field(..., description='Organization ID (used as tenant)')
    filename: str | None = Field(None, description='Filename for job description')
    original_filename: str | None = Field(
        None,
        description='Original filename of the uploaded document',
    )
    source: str | None = Field(
        None, description='Source of the document (e.g. upload, sharepoint)'
    )


class RetrieveRequest(BaseModel):
    """Request schema for the pure RAG retrieval endpoint."""

    query: str = Field(..., description='User query for retrieval')
    organization_id: str = Field(
        ..., description='Organization ID (used as Weaviate tenant)'
    )
    top_k: int | None = Field(
        None,
        description=(
            'Optional override for the number of chunks to return after reranking. '
            'When omitted, the per-query-type suggested top_k from query analysis is used.'
        ),
    )


class RetrievedChunk(BaseModel):
    """Schema for a single chunk returned by the /retrieve endpoint."""

    chunk_id: str = Field(..., description='Unique chunk identifier')
    document_id: str = Field(..., description='Parent document identifier')
    content: str = Field(..., description='Chunk text content')
    score: float = Field(..., description='Relevance score (post-rerank)')
    parent_id: str | None = Field(None, description='Parent chunk ID')
    section_header: str | None = Field(None, description='Section header')
    page_number: int | None = Field(None, description='Page number in source document')
    doc_type: str = Field(..., description='Document type')
    tax_year: int = Field(..., description='Tax year')
    entity_name: str = Field(default='', description='Entity name')
    jurisdiction: str = Field(default='', description='Jurisdiction')
    original_filename: str = Field(default='', description='Original filename')
    is_table: bool = Field(default=False, description='Whether the chunk is a table')
    filer_code: str = Field(default='', description='Filer code')
    binder_code: str = Field(default='', description='Binder code')
    document_number: str = Field(default='', description='Document number')
    document_category: str = Field(
        default='', description='Canonical document category'
    )


class RetrieveResponse(BaseModel):
    """Response schema for the /retrieve endpoint."""

    query: str = Field(..., description='Original query text')
    chunks: list[RetrievedChunk] = Field(
        default_factory=list,
        description='Retrieved chunks ordered by relevance (best first)',
    )
    metadata: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            'Retrieval metadata: query_type, alpha, filters, relaxation level, '
            'broadening info, and entity-resolution flag.'
        ),
    )
