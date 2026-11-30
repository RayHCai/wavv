"""Base schemas shared across message types."""

from pydantic import BaseModel, Field


class WorkerDocumentMessage(BaseModel):
    """Base schema for messages that target a specific document via the worker."""

    document_id: str = Field(
        ..., alias='documentId', description='Unique document ID (UUID)'
    )
    document_key: str = Field(
        ..., alias='documentKey', description='S3 key of the document'
    )

    class Config:
        populate_by_name = True
