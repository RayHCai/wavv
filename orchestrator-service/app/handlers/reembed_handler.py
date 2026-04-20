"""Handler for document re-embed events received via SQS."""

from app.handlers.handler_utils import WorkerForwardHandler
from app.schemas.reembed import ReembedDocumentMessage


def create_reembed_handler() -> WorkerForwardHandler:
    """Create a handler that forwards re-embed messages to the worker."""
    return WorkerForwardHandler(
        schema=ReembedDocumentMessage,
        endpoint='/api/v1/tasks/document-embed',
        label='reembed',
        message_type='reembed_document',
        operation='embedding',
    )
