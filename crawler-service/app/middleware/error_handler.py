"""
Error handling middleware and exception handlers.
"""

from typing import Any

import structlog
from fastapi import HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = structlog.get_logger()


def _get_request_id(request: Request) -> str | None:
    return getattr(request.state, 'request_id', None)


def _error_response(
    status_code: int,
    message: str,
    request_id: str | None = None,
    *,
    details: Any = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    """Build a standardised JSON error response."""
    content: dict[str, Any] = {
        'error': {
            'code': status_code,
            'message': message,
            'request_id': request_id,
        }
    }
    if details is not None:
        content['error']['details'] = details
    return JSONResponse(status_code=status_code, content=content, headers=headers)


async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    """Handle HTTP exceptions."""
    request_id = _get_request_id(request)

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
    request_id = _get_request_id(request)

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
    request_id = _get_request_id(request)

    logger.error(
        'unhandled_exception',
        request_id=request_id,
        error=str(exc),
        error_type=type(exc).__name__,
        path=request.url.path,
        exc_info=True,
    )

    return _error_response(
        status.HTTP_500_INTERNAL_SERVER_ERROR, 'Internal server error', request_id
    )
