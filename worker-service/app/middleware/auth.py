from collections.abc import Callable

import structlog
from fastapi import Request, Response, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.config import settings

logger = structlog.get_logger()

# Paths that don't require authentication
PUBLIC_PATHS = [
    '/',
    '/docs',
    '/redoc',
    '/openapi.json',
    '/api/v1/health',
    '/api/v1/health/ready',
    '/api/v1/health/live',
    '/metrics',
]


class AuthenticationMiddleware(BaseHTTPMiddleware):
    """Middleware for authenticating requests using SECRET_SERVICE_KEY."""

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        """
        Authenticate requests by verifying the X-Service-Secret header.

        Args:
            request: Incoming request
            call_next: Next middleware/endpoint handler

        Returns:
            Response object or 401/403 error
        """
        # Check if path requires authentication
        if request.url.path in PUBLIC_PATHS:
            return await call_next(request)

        # Get the service secret from environment
        expected_secret = settings.SECRET_SERVICE_KEY

        # If no secret is configured, log warning and allow request
        # (for development environments where auth might not be set up yet)
        if not expected_secret:
            logger.warning(
                'auth_disabled',
                path=request.url.path,
                reason='SECRET_SERVICE_KEY not configured',
            )
            return await call_next(request)

        # Get the secret from request header
        service_secret = request.headers.get('X-Service-Secret')

        # Check if header is present
        if not service_secret:
            logger.warning(
                'auth_failed',
                path=request.url.path,
                reason='Missing X-Service-Secret header',
            )
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={
                    'detail': 'Missing authentication header',
                    'error': 'X-Service-Secret header is required',
                },
            )

        # Verify the secret
        if service_secret != expected_secret:
            logger.warning(
                'auth_failed',
                path=request.url.path,
                reason='Invalid X-Service-Secret',
            )

            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={
                    'detail': 'Invalid authentication credentials',
                    'error': 'The provided X-Service-Secret is invalid',
                },
            )

        # Authentication successful
        logger.debug('auth_successful', path=request.url.path)

        return await call_next(request)
