"""
Main FastAPI application entry point.
"""

import asyncio
import logging
from contextlib import asynccontextmanager, suppress

import structlog
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from prometheus_fastapi_instrumentator import Instrumentator

from app.core.config import settings
from app.handlers.deletion_handler import DeletionHandler
from app.handlers.reembed_handler import create_reembed_handler
from app.handlers.reprocess_handler import create_reprocess_handler
from app.handlers.s3_event_handler import S3EventHandler
from app.handlers.sharepoint_sync_handler import SharePointSyncHandler
from app.middleware.error_handler import (
    general_exception_handler,
    http_exception_handler,
    validation_exception_handler,
)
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

# Registry of active SQS consumers: name → {consumer, polling_task}
_consumers: dict[str, dict] = {}


def _register_consumer(
    handler,
    queue_url: str,
    consumer_name: str,
) -> None:
    """
    Initialize an SQS consumer, start its polling task, and register it.

    Args:
        handler: Message handler instance
        queue_url: SQS queue URL
        consumer_name: Name for logging and registry lookup
    """
    consumer = SQSConsumer(
        queue_url=queue_url,
        message_handler=handler,
        consumer_name=consumer_name,
    )
    polling_task = asyncio.create_task(consumer.start_polling())
    _consumers[consumer_name] = {'consumer': consumer, 'polling_task': polling_task}
    logger.info(
        'consumer_initialized', consumer_name=consumer_name, queue_url=queue_url
    )


async def _close_handler_clients(handler) -> None:
    """Close any BaseAPIClient instances held by a message handler."""
    for attr in vars(handler).values():
        if hasattr(attr, 'close') and callable(attr.close):
            with suppress(Exception):
                await attr.close()


async def _shutdown_all_consumers() -> None:
    """Shutdown all registered SQS consumers and cancel their polling tasks."""
    for name, entry in _consumers.items():
        consumer: SQSConsumer = entry['consumer']
        polling_task: asyncio.Task = entry['polling_task']

        await consumer.stop_polling()
        polling_task.cancel()
        with suppress(asyncio.CancelledError):
            await polling_task

        await _close_handler_clients(consumer.message_handler)

        logger.info('consumer_stopped', consumer_name=name)

    _consumers.clear()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.

    Args:
        _app: FastAPI application instance (unused but required by FastAPI)
    """
    # Startup
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    if settings.SQS_POLLING_ENABLED and settings.S3_EVENTS_QUEUE_URL:
        _register_consumer(
            S3EventHandler(), settings.S3_EVENTS_QUEUE_URL, 's3_event_consumer'
        )

    if settings.SHAREPOINT_SYNC_QUEUE_ENABLED and settings.SHAREPOINT_SYNC_QUEUE_URL:
        _register_consumer(
            SharePointSyncHandler(),
            settings.SHAREPOINT_SYNC_QUEUE_URL,
            'sharepoint_sync_consumer',
        )

    if settings.REEMBED_QUEUE_ENABLED and settings.REEMBED_QUEUE_URL:
        _register_consumer(
            create_reembed_handler(),
            settings.REEMBED_QUEUE_URL,
            'reembed_consumer',
        )

    if settings.REPROCESS_QUEUE_ENABLED and settings.REPROCESS_QUEUE_URL:
        _register_consumer(
            create_reprocess_handler(),
            settings.REPROCESS_QUEUE_URL,
            'reprocess_consumer',
        )

    if settings.DELETION_QUEUE_ENABLED and settings.DELETION_QUEUE_URL:
        _register_consumer(
            DeletionHandler(),
            settings.DELETION_QUEUE_URL,
            'deletion_consumer',
        )

    logger.info('application_started')

    yield

    # Shutdown
    logger.info('application_shutting_down')
    await _shutdown_all_consumers()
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

# Register exception handlers
app.add_exception_handler(HTTPException, http_exception_handler)  # type: ignore[arg-type]
app.add_exception_handler(RequestValidationError, validation_exception_handler)  # type: ignore[arg-type]
app.add_exception_handler(Exception, general_exception_handler)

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
