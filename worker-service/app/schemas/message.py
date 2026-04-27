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


class _DocumentRequestBase(BaseModel):
    """Shared fields across document task request models."""

    document_key: str = Field(..., description='Unique document identifier (S3 key)')
    document_url: str = Field(..., description='URL to the document')
    parent_job_id: str | None = Field(
        None, description='Parent ServiceJob ID for tracking'
    )
    child_job_id: str | None = Field(
        None, description='Child ServiceJob ID for status updates'
    )
    filename: str | None = Field(None, description='Filename for job description')


class DocumentProcessingRequest(_DocumentRequestBase):
    """Request schema for document processing tasks."""

    processing_options: dict[str, Any] = Field(
        default_factory=dict, description='Document processing options'
    )
    document_id: str | None = Field(None, description='Document ID for job creation')
    organization_id: str | None = Field(
        None, description='Organization ID for job creation'
    )


class DocumentEmbedRequest(_DocumentRequestBase):
    """Request schema for document embedding tasks."""

    document_id: str = Field(
        ..., description='Unique parent document identifier (UUID)'
    )
    embedding_options: dict[str, Any] = Field(
        default_factory=dict, description='Document embedding options'
    )
    organization_id: str = Field(..., description='Organization ID (used as tenant)')
    sharepoint_site_id: str | None = Field(
        None,
        description='SharePoint site ID (optional, not all documents are from SharePoint)',
    )
    original_filename: str | None = Field(
        None,
        description='Original filename of the uploaded document, stored in embedding metadata',
    )
    resume: bool = Field(
        default=False,
        description='If true, skip chunks already in Weaviate instead of re-embedding everything',
    )
    collection_name: str | None = Field(
        None,
        description=(
            'Weaviate collection to insert into. '
            'Defaults to TaxDocuments. Use TaxLibrary or TaxLaw for other sources.'
        ),
    )


class DocumentMetadataRequest(_DocumentRequestBase):
    """Request schema for document metadata extraction tasks."""

    document_id: str = Field(
        ..., description='Unique parent document identifier (UUID)'
    )
    organization_id: str = Field(..., description='Organization ID (used as tenant)')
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


# ---------------------------------------------------------------------------
# Project Management (PM) schemas
# ---------------------------------------------------------------------------


class PmEmbedRequest(BaseModel):
    """Request schema for PM entity embedding (upsert)."""

    entity_id: str = Field(..., description='CUID of the PM entity')
    entity_type: str = Field(..., description="One of 'project', 'task', or 'comment'")
    organization_id: str = Field(..., description='Organization ID (Weaviate tenant)')
    data: dict[str, Any] = Field(
        ...,
        description='Full PM entity payload (project/task/comment fields)',
    )


class PmEmbedBatchItem(BaseModel):
    """A single entity within a batch embed request."""

    entity_id: str = Field(..., description='CUID of the PM entity')
    entity_type: str = Field(..., description="One of 'project', 'task', or 'comment'")
    data: dict[str, Any] = Field(
        ...,
        description='Full PM entity payload (project/task/comment fields)',
    )


class PmEmbedBatchRequest(BaseModel):
    """Request schema for batch PM entity embedding."""

    organization_id: str = Field(..., description='Organization ID (Weaviate tenant)')
    entities: list[PmEmbedBatchItem] = Field(
        ...,
        description='List of PM entities to embed',
        max_length=500,
    )


class PmDeleteRequest(BaseModel):
    """Request schema for PM entity deletion from Weaviate."""

    entity_id: str = Field(..., description='CUID of the PM entity to delete')
    entity_type: str = Field(..., description="One of 'project', 'task', or 'comment'")
    organization_id: str = Field(..., description='Organization ID (Weaviate tenant)')


class PmRetrieveRequest(BaseModel):
    """Request schema for PM retrieval."""

    query: str = Field(..., description='Natural-language search query')
    organization_id: str = Field(..., description='Organization ID (Weaviate tenant)')
    top_k: int | None = Field(
        None, description='Number of results to return after reranking'
    )


class PmRetrievedItem(BaseModel):
    """Schema for a single PM entity returned by PM retrieval."""

    entity_id: str = Field(..., description='CUID of the PM entity')
    entity_type: str = Field(..., description="'project', 'task', or 'comment'")
    content: str = Field(..., description='Serialized searchable text')
    score: float = Field(..., description='Relevance score (post-rerank)')
    project_id: str = Field(default='', description='Parent project ID')
    project_name: str = Field(default='', description='Parent project name')
    task_id: str = Field(default='', description='Task ID (empty for projects)')
    task_name: str = Field(default='', description='Task name (empty for projects)')
    task_number: int = Field(default=0, description='Task number')
    section_name: str = Field(default='', description='Section/column name')
    approval_status: str = Field(default='', description='Approval status')
    due_date: str = Field(default='', description='Due date (ISO string)')
    created_by: str = Field(default='', description='Creator user ID')
    created_by_name: str = Field(default='', description='Creator display name')
    assignees: list[str] = Field(default_factory=list, description='Assignee user IDs')
    is_resolved: bool = Field(default=False, description='Comment resolved status')
    created_at: str = Field(default='', description='Created timestamp')
    updated_at: str = Field(default='', description='Updated timestamp')


class PmRetrieveResponse(BaseModel):
    """Response schema for PM retrieval."""

    query: str = Field(..., description='Original query text')
    items: list[PmRetrievedItem] = Field(
        default_factory=list,
        description='Retrieved PM entities ordered by relevance',
    )
    metadata: dict[str, Any] = Field(
        default_factory=dict,
        description='Retrieval metadata: query_type, alpha, filters, etc.',
    )
