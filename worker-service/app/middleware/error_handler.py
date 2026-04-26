"""
Error handling middleware and exception handlers.
"""

from typing import Any

import structlog
from fastapi import HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = structlog.get_logger()


def _error_response(
    status_code: int,
    message: str,
    request_id: str | None,
    details: Any | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    """Build a consistent error response."""
    body: dict[str, Any] = {
        'code': status_code,
        'message': message,
        'details': details,
        'request_id': request_id,
    }
    return JSONResponse(
        status_code=status_code,
        content={'error': body},
        headers=headers,
    )


async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    """Handle HTTP exceptions."""
    request_id = getattr(request.state, 'request_id', None)

    logger.warning(
        'http_exception',
        request_id=request_id,
        status_code=exc.status_code,
        detail=exc.detail,
        path=request.url.path,
    )

    return _error_response(exc.status_code, exc.detail, request_id, headers=exc.headers)


async def validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Handle request validation errors."""
    request_id = getattr(request.state, 'request_id', None)

    logger.warning(
        'validation_error',
        request_id=request_id,
        errors=exc.errors(),
        path=request.url.path,
    )

    return _error_response(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        'Validation error',
        request_id,
        details=exc.errors(),
    )


async def general_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Handle unexpected exceptions."""
    request_id = getattr(request.state, 'request_id', None)

    logger.error(
        'unhandled_exception',
        request_id=request_id,
        error=str(exc),
        error_type=type(exc).__name__,
        path=request.url.path,
        exc_info=True,
    )

    return _error_response(
        status.HTTP_500_INTERNAL_SERVER_ERROR,
        'Internal server error',
        request_id,
    )
