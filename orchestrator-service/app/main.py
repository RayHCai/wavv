"""
Main FastAPI application entry point.
"""
import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from typing import Optional

import structlog
from fastapi import FastAPI
from prometheus_fastapi_instrumentator import Instrumentator

from app.core.config import settings
from app.handlers.chat_message_handler import ChatMessageHandler
from app.handlers.deletion_handler import DeletionHandler
from app.handlers.reembed_handler import ReembedHandler
from app.handlers.reprocess_handler import ReprocessHandler
from app.handlers.s3_event_handler import S3EventHandler
from app.handlers.sharepoint_sync_handler import SharePointSyncHandler
from app.middleware.logging import LoggingMiddleware
from app.services.sqs_consumer import SQSConsumer

# Configure structured logging
structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt='iso'),
        structlog.processors.JSONRenderer()
        if settings.LOG_FORMAT == 'json'
        else structlog.dev.ConsoleRenderer(),
    ],
    wrapper_class=structlog.make_filtering_bound_logger(
        getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO)
    ),
    context_class=dict,
    logger_factory=structlog.PrintLoggerFactory(),
    cache_logger_on_first_use=True,
)

logger = structlog.get_logger()

# Global SQS consumer instances
s3_consumer = None
sharepoint_consumer = None
chat_message_consumer = None
reembed_consumer = None
reprocess_consumer = None
deletion_consumer = None
s3_polling_task = None
sharepoint_polling_task = None
chat_message_polling_task = None
reembed_polling_task = None
reprocess_polling_task = None
deletion_polling_task = None


def _initialize_consumer(
    handler,
    queue_url: str,
    consumer_name: str,
) -> SQSConsumer:
    """
    Initialize an SQS consumer with the given handler and configuration.

    Args:
        handler: Message handler instance
        queue_url: SQS queue URL
        consumer_name: Name for logging purposes

    Returns:
        Initialized SQSConsumer instance
    """
    consumer = SQSConsumer(
        queue_url=queue_url,
        message_handler=handler,
        consumer_name=consumer_name,
    )
    logger.info(
        'consumer_initialized', consumer_name=consumer_name, queue_url=queue_url
    )
    return consumer


async def _shutdown_consumer(
    consumer: Optional[SQSConsumer],
    polling_task: Optional[asyncio.Task],
) -> None:
    """
    Shutdown an SQS consumer and cancel its polling task.

    Args:
        consumer: SQSConsumer instance to shutdown
        polling_task: Polling task to cancel
    """
    if consumer:
        await consumer.stop_polling()

    if polling_task:
        polling_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await polling_task


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.

    Args:
        _app: FastAPI application instance (unused but required by FastAPI)
    """
    global s3_consumer, sharepoint_consumer, chat_message_consumer, reembed_consumer, reprocess_consumer, deletion_consumer, s3_polling_task, sharepoint_polling_task, chat_message_polling_task, reembed_polling_task, reprocess_polling_task, deletion_polling_task  # noqa: PLW0603

    # Startup
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    # Initialize S3 event consumer
    if settings.SQS_POLLING_ENABLED and settings.S3_EVENTS_QUEUE_URL:
        s3_consumer = _initialize_consumer(
            S3EventHandler(), settings.S3_EVENTS_QUEUE_URL, 's3_event_consumer'
        )
        s3_polling_task = asyncio.create_task(s3_consumer.start_polling())

    # Initialize SharePoint sync consumer
    if settings.SHAREPOINT_SYNC_QUEUE_ENABLED and settings.SHAREPOINT_SYNC_QUEUE_URL:
        sharepoint_consumer = _initialize_consumer(
            SharePointSyncHandler(),
            settings.SHAREPOINT_SYNC_QUEUE_URL,
            'sharepoint_sync_consumer',
        )
        sharepoint_polling_task = asyncio.create_task(
            sharepoint_consumer.start_polling()
        )

    # Initialize Chat Message consumer
    if settings.CHAT_MESSAGE_QUEUE_ENABLED and settings.CHAT_MESSAGE_QUEUE_URL:
        chat_message_consumer = _initialize_consumer(
            ChatMessageHandler(),
            settings.CHAT_MESSAGE_QUEUE_URL,
            'chat_message_consumer',
        )
        chat_message_polling_task = asyncio.create_task(
            chat_message_consumer.start_polling()
        )

    # Initialize Reembed consumer
    if settings.REEMBED_QUEUE_ENABLED and settings.REEMBED_QUEUE_URL:
        reembed_consumer = _initialize_consumer(
            ReembedHandler(),
            settings.REEMBED_QUEUE_URL,
            'reembed_consumer',
        )
        reembed_polling_task = asyncio.create_task(reembed_consumer.start_polling())

    # Initialize Reprocess consumer
    if settings.REPROCESS_QUEUE_ENABLED and settings.REPROCESS_QUEUE_URL:
        reprocess_consumer = _initialize_consumer(
            ReprocessHandler(),
            settings.REPROCESS_QUEUE_URL,
            'reprocess_consumer',
        )
        reprocess_polling_task = asyncio.create_task(reprocess_consumer.start_polling())

    # Initialize Deletion consumer
    if settings.DELETION_QUEUE_ENABLED and settings.DELETION_QUEUE_URL:
        deletion_consumer = _initialize_consumer(
            DeletionHandler(),
            settings.DELETION_QUEUE_URL,
            'deletion_consumer',
        )
        deletion_polling_task = asyncio.create_task(deletion_consumer.start_polling())

    logger.info('application_started')

    yield

    # Shutdown
    logger.info('application_shutting_down')

    # Stop all consumers
    await _shutdown_consumer(s3_consumer, s3_polling_task)
    await _shutdown_consumer(sharepoint_consumer, sharepoint_polling_task)
    await _shutdown_consumer(chat_message_consumer, chat_message_polling_task)
    await _shutdown_consumer(reembed_consumer, reembed_polling_task)
    await _shutdown_consumer(reprocess_consumer, reprocess_polling_task)
    await _shutdown_consumer(deletion_consumer, deletion_polling_task)

    logger.info('application_stopped')


# Create FastAPI application
app = FastAPI(
    title=settings.PROJECT_NAME,
    description=settings.DESCRIPTION,
    version=settings.VERSION,
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

# Add logging middleware
app.add_middleware(LoggingMiddleware)

# Add Prometheus metrics (if enabled)
if settings.ENABLE_METRICS:
    Instrumentator().instrument(app).expose(app, endpoint='/metrics')


@app.get('/health')
async def health():
    """Health check endpoint for ECS container health checks."""
    return {'status': 'healthy'}


if __name__ == '__main__':
    import uvicorn

    uvicorn.run(
        'app.main:app',
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.RELOAD,
        log_level=settings.LOG_LEVEL.lower(),
    )
