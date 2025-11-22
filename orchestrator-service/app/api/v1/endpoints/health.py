"""
Health check and monitoring endpoints.
"""
from datetime import datetime, timezone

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
        'timestamp': datetime.now(tz=timezone.utc).isoformat(),
        'service': settings.PROJECT_NAME,
        'version': settings.VERSION,
        'environment': settings.ENVIRONMENT,
    }


@router.get('/health/ready')
async def readiness_check() -> dict:
    """
    Readiness check endpoint.

    TODO: Add checks for external API connectivity if needed.

    Returns:
        Readiness status information
    """
    # TODO: Check external API connectivity
    # try:
    #     async with httpx.AsyncClient() as client:
    #         response = await client.get(f"{EXTERNAL_API_URL}/health")
    #         api_status = "connected" if response.status_code == 200 else "error"
    # except Exception as e:
    #     api_status = f"error: {str(e)}"

    return {
        'status': 'ready',
        'timestamp': datetime.now(tz=timezone.utc).isoformat(),
        'service': settings.PROJECT_NAME,
        'version': settings.VERSION,
        'checks': {
            # Add external service checks here
        },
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
        'timestamp': datetime.now(tz=timezone.utc).isoformat(),
    }
