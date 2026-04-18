"""
Health check and monitoring endpoints.
"""

from datetime import UTC, datetime

from fastapi import APIRouter

from app.core.config import settings

router = APIRouter()


@router.get('/health')
async def health_check() -> dict:
    """
    Basic health check endpoint.

    Returns:
        Health status information
    """
    return {
        'status': 'healthy',
        'timestamp': datetime.now(tz=UTC).isoformat(),
        'service': settings.PROJECT_NAME,
        'version': settings.VERSION,
        'environment': settings.ENVIRONMENT,
    }


@router.get('/health/ready')
async def readiness_check() -> dict:
    """
    Readiness check endpoint.

    Returns:
        Readiness status information
    """
    return {
        'status': 'ready',
        'timestamp': datetime.now(tz=UTC).isoformat(),
        'service': settings.PROJECT_NAME,
        'version': settings.VERSION,
    }


@router.get('/health/live')
async def liveness_check() -> dict:
    """
    Liveness check endpoint (minimal check for container orchestration).

    Returns:
        Liveness status
    """
    return {
        'status': 'alive',
        'timestamp': datetime.now(tz=UTC).isoformat(),
    }
