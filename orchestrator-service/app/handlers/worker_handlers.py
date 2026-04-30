"""Factory functions for SQS → Worker forwarding handlers.

Each handler is a configured WorkerForwardHandler that parses an SQS message
and POSTs it to the appropriate worker endpoint.
"""

from app.handlers.handler_utils import WorkerForwardHandler
from app.schemas.reembed import ReembedDocumentMessage
from app.schemas.reprocess import ReprocessDocumentMessage
from app.services.worker_service_client import WorkerServiceClient


def create_reembed_handler(
    worker_service_client: WorkerServiceClient | None = None,
) -> WorkerForwardHandler:
    """Create a handler that forwards re-embed messages to the worker."""
    return WorkerForwardHandler(
        schema=ReembedDocumentMessage,
        endpoint='/api/v1/tasks/document-embed',
        label='reembed',
        message_type='reembed_document',
        operation='embedding',
        worker_service_client=worker_service_client,
    )


def create_reprocess_handler(
    worker_service_client: WorkerServiceClient | None = None,
) -> WorkerForwardHandler:
    """Create a handler that forwards re-process messages to the worker."""
    return WorkerForwardHandler(
        schema=ReprocessDocumentMessage,
        endpoint='/api/v1/tasks/document',
        label='reprocess',
        message_type='reprocess_document',
        operation='processing',
        extra_payload={'processing_options': {}},
        worker_service_client=worker_service_client,
    )
