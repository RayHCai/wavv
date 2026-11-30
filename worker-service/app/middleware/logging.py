"""
Logging middleware for request/response logging.
"""

import time
import uuid
from collections.abc import Callable

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

logger = structlog.get_logger()


class LoggingMiddleware(BaseHTTPMiddleware):
    """Middleware for logging all requests and responses."""

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        """
        Process request and log details.

        Args:
            request: Incoming request
            call_next: Next middleware/endpoint handler

        Returns:
            Response object
        """
        # Generate request ID
        request_id = str(uuid.uuid4())
        request.state.request_id = request_id

        # Start timer
        start_time = time.time()

        # Log request
        logger.info(
            'request_started',
            request_id=request_id,
            method=request.method,
            path=request.url.path,
            client_host=request.client.host if request.client else None,
        )

        # Process request
        response = None
        exc_to_raise = None
        try:
            response = await call_next(request)
        except Exception as exc:
            exc_to_raise = exc
        finally:
            duration = round(time.time() - start_time, 4)

        if exc_to_raise is not None:
            logger.exception(
                'request_failed',
                request_id=request_id,
                method=request.method,
                path=request.url.path,
                duration_seconds=duration,
                error=str(exc_to_raise),
            )
            raise exc_to_raise

        # Log response
        logger.info(
            'request_completed',
            request_id=request_id,
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_seconds=duration,
        )

        # Add request ID to response headers
        response.headers['X-Request-ID'] = request_id

        return response
