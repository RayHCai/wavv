"""Celery task definitions for the worker service.

All tasks are imported here so that Celery autodiscovery
(``celery_app.autodiscover_tasks(['app.services'])``) registers them.
"""

from app.services.tasks.embedding import (
    embed_chunk_batch_task,
    embed_document_task,
    embedding_chord_error_handler,
    embedding_complete_callback,
)
from app.services.tasks.metadata import document_metadata_task
from app.services.tasks.processing import (
    process_document_batch_task,
    process_document_chord_error_handler,
    process_document_complete_callback,
    process_document_gpu_task,
    process_document_task,
)

__all__ = [
    'document_metadata_task',
    'embed_chunk_batch_task',
    'embed_document_task',
    'embedding_chord_error_handler',
    'embedding_complete_callback',
    'process_document_batch_task',
    'process_document_chord_error_handler',
    'process_document_complete_callback',
    'process_document_gpu_task',
    'process_document_task',
]
