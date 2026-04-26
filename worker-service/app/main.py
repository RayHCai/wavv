"""
Main FastAPI application entry point.
"""

import logging
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from prometheus_fastapi_instrumentator import Instrumentator

from app.api.v1.router import api_router
from app.core.config import settings
from app.middleware.auth import AuthenticationMiddleware
from app.middleware.error_handler import (
    general_exception_handler,
    http_exception_handler,
    validation_exception_handler,
)
from app.middleware.logging import LoggingMiddleware
from app.services.business_logic.weaviate_schema import validate_schema_consistency
from app.services.weaviate_client import ShardWarmingUpError

# Configure structured logging
structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt='iso'),
        structlog.processors.JSONRenderer()  # type: ignore[list-item]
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


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.

    Args:
        _app: FastAPI application instance (unused but required by FastAPI)
    """
    # Startup
    logger.info('application_starting', environment=settings.ENVIRONMENT)

    # Fail-fast schema/code drift check — verifies every PROP_* constant is
    # wired through the write path, read path, and Weaviate schema definition.
    validate_schema_consistency()
    logger.info('weaviate_schema_consistency_ok')

    # Note: Celery workers are started separately via:
    # celery -A app.services.celery_app worker --loglevel=info
    logger.info('application_started')

    yield

    # Shutdown
    logger.info('application_shutting_down')

    # FastAPI cleanup here if needed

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

# Add authentication middleware (before logging to avoid logging unauthenticated requests)
app.add_middleware(AuthenticationMiddleware)

# Add logging middleware
app.add_middleware(LoggingMiddleware)

# Register exception handlers


async def _shard_warming_handler(_request, exc: ShardWarmingUpError):
    """Return 503 with Retry-After when a Weaviate shard is still cold."""
    from fastapi.responses import JSONResponse

    return JSONResponse(
        status_code=503,
        content={'detail': str(exc), 'retry_after': exc.retry_after},
        headers={'Retry-After': str(exc.retry_after)},
    )


app.add_exception_handler(ShardWarmingUpError, _shard_warming_handler)  # type: ignore[arg-type]
app.add_exception_handler(HTTPException, http_exception_handler)  # type: ignore[arg-type]
app.add_exception_handler(RequestValidationError, validation_exception_handler)  # type: ignore[arg-type]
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
        'task_queue': 'Celery with Redis',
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
