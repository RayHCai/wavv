"""
Main FastAPI application entry point.
"""
import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from prometheus_fastapi_instrumentator import Instrumentator

from app.api.v1.router import api_router
from app.core.config import settings
from app.middleware.error_handler import (
    general_exception_handler,
    http_exception_handler,
    validation_exception_handler,
)
from app.middleware.logging import LoggingMiddleware
from app.services.message_handler import MessageHandler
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

# Global SQS consumer instance
sqs_consumer = None
polling_task = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.

    Args:
        _app: FastAPI application instance (unused but required by FastAPI)
    """
    global sqs_consumer, polling_task  # noqa: PLW0603

    # Startup
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    # Initialize message handler and SQS consumer
    message_handler = MessageHandler()
    sqs_consumer = SQSConsumer(message_handler)

    # Start SQS polling in background
    if settings.SQS_POLLING_ENABLED:
        polling_task = asyncio.create_task(sqs_consumer.start_polling())
        logger.info('sqs_consumer_initialized')

    logger.info('application_started')

    yield

    # Shutdown
    logger.info('application_shutting_down')

    # Stop SQS consumer
    if sqs_consumer:
        await sqs_consumer.stop_polling()

    # Cancel polling task
    if polling_task:
        polling_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await polling_task

    logger.info('application_stopped')


# Create FastAPI application
app = FastAPI(
    title=settings.PROJECT_NAME,
    description=settings.DESCRIPTION,
    version=settings.VERSION,
    lifespan=lifespan,
    docs_url='/docs' if settings.ENVIRONMENT != 'production' else None,
    redoc_url='/redoc' if settings.ENVIRONMENT != 'production' else None,
    openapi_url='/openapi.json' if settings.ENVIRONMENT != 'production' else None,
)

# Add CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.BACKEND_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)

# Add logging middleware
app.add_middleware(LoggingMiddleware)

# Register exception handlers
app.add_exception_handler(HTTPException, http_exception_handler)
app.add_exception_handler(RequestValidationError, validation_exception_handler)
app.add_exception_handler(Exception, general_exception_handler)

# Add Prometheus metrics (if enabled)
if settings.ENABLE_METRICS:
    Instrumentator().instrument(app).expose(app, endpoint='/metrics')

# Include API router
app.include_router(api_router, prefix=settings.API_V1_STR)


@app.get('/', tags=['root'])
async def root() -> dict:
    """
    Root endpoint with API information.

    Returns:
        API information
    """
    return {
        'name': settings.PROJECT_NAME,
        'version': settings.VERSION,
        'environment': settings.ENVIRONMENT,
        'description': settings.DESCRIPTION,
        'sqs_polling_enabled': settings.SQS_POLLING_ENABLED,
        'docs_url': '/docs' if settings.ENVIRONMENT != 'production' else None,
    }


if __name__ == '__main__':
    import uvicorn

    uvicorn.run(
        'app.main:app',
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.RELOAD,
        log_level=settings.LOG_LEVEL.lower(),
    )
