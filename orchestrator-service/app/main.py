"""
Main FastAPI application entry point.
"""
import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI
from prometheus_fastapi_instrumentator import Instrumentator

from app.core.config import settings
from app.handlers.s3_event_handler import S3EventHandler
from app.handlers.sharepoint_sync_handler import SharePointSyncHandler
from app.handlers.worker_completion_handler import WorkerCompletionHandler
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
worker_completion_consumer = None
s3_polling_task = None
sharepoint_polling_task = None
worker_completion_polling_task = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.

    Args:
        _app: FastAPI application instance (unused but required by FastAPI)
    """
    global s3_consumer, sharepoint_consumer, worker_completion_consumer, s3_polling_task, sharepoint_polling_task, worker_completion_polling_task  # noqa: PLW0603

    # Startup
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    # Initialize S3 event consumer
    if settings.SQS_POLLING_ENABLED and settings.SQS_QUEUE_URL:
        s3_handler = S3EventHandler()
        s3_consumer = SQSConsumer(
            queue_url=settings.SQS_QUEUE_URL,
            message_handler=s3_handler,
            consumer_name='s3_event_consumer',
        )

        s3_polling_task = asyncio.create_task(s3_consumer.start_polling())

        logger.info('s3_consumer_initialized', queue_url=settings.SQS_QUEUE_URL)

    # Initialize SharePoint sync consumer
    if settings.SHAREPOINT_SYNC_QUEUE_ENABLED and settings.SHAREPOINT_SYNC_QUEUE_URL:
        sharepoint_handler = SharePointSyncHandler()
        sharepoint_consumer = SQSConsumer(
            queue_url=settings.SHAREPOINT_SYNC_QUEUE_URL,
            message_handler=sharepoint_handler,
            consumer_name='sharepoint_sync_consumer',
        )

        sharepoint_polling_task = asyncio.create_task(
            sharepoint_consumer.start_polling()
        )

        logger.info(
            'sharepoint_consumer_initialized',
            queue_url=settings.SHAREPOINT_SYNC_QUEUE_URL,
        )

    # Initialize Worker Completion consumer
    if (
        settings.WORKER_COMPLETION_QUEUE_ENABLED
        and settings.WORKER_COMPLETION_QUEUE_URL
    ):
        worker_completion_handler = WorkerCompletionHandler()
        worker_completion_consumer = SQSConsumer(
            queue_url=settings.WORKER_COMPLETION_QUEUE_URL,
            message_handler=worker_completion_handler,
            consumer_name='worker_completion_consumer',
        )

        worker_completion_polling_task = asyncio.create_task(
            worker_completion_consumer.start_polling()
        )

        logger.info(
            'worker_completion_consumer_initialized',
            queue_url=settings.WORKER_COMPLETION_QUEUE_URL,
        )

    logger.info('application_started')

    yield

    # Shutdown
    logger.info('application_shutting_down')

    # Stop S3 consumer
    if s3_consumer:
        await s3_consumer.stop_polling()

    # Stop SharePoint consumer
    if sharepoint_consumer:
        await sharepoint_consumer.stop_polling()

    # Stop Worker Completion consumer
    if worker_completion_consumer:
        await worker_completion_consumer.stop_polling()

    # Cancel polling tasks
    if s3_polling_task:
        s3_polling_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await s3_polling_task

    if sharepoint_polling_task:
        sharepoint_polling_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await sharepoint_polling_task

    if worker_completion_polling_task:
        worker_completion_polling_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await worker_completion_polling_task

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


if __name__ == '__main__':
    import uvicorn

    uvicorn.run(
        'app.main:app',
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.RELOAD,
        log_level=settings.LOG_LEVEL.lower(),
    )
