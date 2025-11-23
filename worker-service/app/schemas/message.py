"""
Pydantic schemas for task submissions and results.
"""
from datetime import datetime
from enum import Enum
from typing import Any, Dict, Optional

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
    parameters: Dict[str, Any] = Field(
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
    result: Optional[Any] = Field(None, description='Task result if completed')
    error: Optional[str] = Field(None, description='Error message if failed')
    traceback: Optional[str] = Field(None, description='Error traceback if failed')
    created_at: Optional[datetime] = Field(None, description='Task creation timestamp')
    started_at: Optional[datetime] = Field(None, description='Task start timestamp')
    completed_at: Optional[datetime] = Field(
        None, description='Task completion timestamp'
    )


class DocumentProcessingRequest(BaseModel):
    """Request schema for document processing tasks."""

    document_key: str = Field(..., description='Unique document identifier')
    document_url: str = Field(..., description='URL to the document')
    processing_options: Dict[str, Any] = Field(
        default_factory=dict, description='Document processing options'
    )
