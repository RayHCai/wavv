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
from app.handlers.s3_event_handler import S3EventHandler
from app.handlers.sharepoint_sync_handler import SharePointSyncHandler
from app.handlers.worker_handlers import (
    create_reembed_handler,
    create_reprocess_handler,
)
from app.middleware.error_handler import (
    general_exception_handler,
    http_exception_handler,
    validation_exception_handler,
)
from app.middleware.logging import LoggingMiddleware
from app.services.core_api_client import CoreAPIClient
from app.services.sqs_consumer import SQSConsumer
from app.services.worker_service_client import WorkerServiceClient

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

# Shared service clients (created once, injected into all handlers)
_shared_clients: dict[str, CoreAPIClient | WorkerServiceClient] = {}


def _register_consumer(
    handler,
    queue_url: str,
    consumer_name: str,
) -> None:
    """Initialize an SQS consumer, start its polling task, and register it."""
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


async def _shutdown_all_consumers() -> None:
    """Shutdown all registered SQS consumers and cancel their polling tasks."""
    for name, entry in _consumers.items():
        consumer: SQSConsumer = entry['consumer']
        polling_task: asyncio.Task = entry['polling_task']

        await consumer.stop_polling()
        polling_task.cancel()
        with suppress(asyncio.CancelledError):
            await polling_task

        logger.info('consumer_stopped', consumer_name=name)

    _consumers.clear()

    # Close shared clients
    for client in _shared_clients.values():
        with suppress(Exception):
            await client.close()
    _shared_clients.clear()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Lifespan context manager for startup and shutdown events."""
    # Startup — create shared service clients
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    core_api_client = CoreAPIClient()
    worker_service_client = WorkerServiceClient()
    _shared_clients['core_api'] = core_api_client
    _shared_clients['worker_service'] = worker_service_client

    if settings.SQS_POLLING_ENABLED and settings.S3_EVENTS_QUEUE_URL:
        _register_consumer(
            S3EventHandler(core_api_client, worker_service_client),
            settings.S3_EVENTS_QUEUE_URL,
            's3_event_consumer',
        )

    if settings.SHAREPOINT_SYNC_QUEUE_ENABLED and settings.SHAREPOINT_SYNC_QUEUE_URL:
        _register_consumer(
            SharePointSyncHandler(core_api_client),
            settings.SHAREPOINT_SYNC_QUEUE_URL,
            'sharepoint_sync_consumer',
        )

    if settings.REEMBED_QUEUE_ENABLED and settings.REEMBED_QUEUE_URL:
        _register_consumer(
            create_reembed_handler(worker_service_client),
            settings.REEMBED_QUEUE_URL,
            'reembed_consumer',
        )

    if settings.REPROCESS_QUEUE_ENABLED and settings.REPROCESS_QUEUE_URL:
        _register_consumer(
            create_reprocess_handler(worker_service_client),
            settings.REPROCESS_QUEUE_URL,
            'reprocess_consumer',
        )

    if settings.DELETION_QUEUE_ENABLED and settings.DELETION_QUEUE_URL:
        _register_consumer(
            DeletionHandler(core_api_client, worker_service_client),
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
