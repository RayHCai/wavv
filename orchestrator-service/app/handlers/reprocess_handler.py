"""Handler for document re-process events received via SQS."""

from app.handlers.handler_utils import WorkerForwardHandler
from app.schemas.reprocess import ReprocessDocumentMessage


def create_reprocess_handler() -> WorkerForwardHandler:
    """Create a handler that forwards re-process messages to the worker."""
    return WorkerForwardHandler(
        schema=ReprocessDocumentMessage,
        endpoint='/api/v1/tasks/document',
        label='reprocess',
        message_type='reprocess_document',
        operation='processing',
        extra_payload={'processing_options': {}},
    )
