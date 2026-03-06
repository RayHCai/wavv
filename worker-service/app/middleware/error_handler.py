"""
Error handling middleware and exception handlers.
"""

import structlog
from fastapi import HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = structlog.get_logger()


async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    """
    Handle HTTP exceptions.

    Args:
        request: The request that caused the exception
        exc: The HTTP exception

    Returns:
        JSON response with error details
    """
    request_id = getattr(request.state, 'request_id', None)

    logger.warning(
        'http_exception',
        request_id=request_id,
        status_code=exc.status_code,
        detail=exc.detail,
        path=request.url.path,
    )

    return JSONResponse(
        status_code=exc.status_code,
        content={
            'error': {
                'code': exc.status_code,
                'message': exc.detail,
                'request_id': request_id,
            }
        },
        headers=exc.headers,
    )


async def validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """
    Handle request validation errors.

    Args:
        request: The request that caused the exception
        exc: The validation error

    Returns:
        JSON response with validation error details
    """
    request_id = getattr(request.state, 'request_id', None)

    logger.warning(
        'validation_error',
        request_id=request_id,
        errors=exc.errors(),
        path=request.url.path,
    )

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            'error': {
                'code': status.HTTP_422_UNPROCESSABLE_ENTITY,
                'message': 'Validation error',
                'details': exc.errors(),
                'request_id': request_id,
            }
        },
    )


async def general_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """
    Handle unexpected exceptions.

    Args:
        request: The request that caused the exception
        exc: The exception

    Returns:
        JSON response with generic error message
    """
    request_id = getattr(request.state, 'request_id', None)

    logger.error(
        'unhandled_exception',
        request_id=request_id,
        error=str(exc),
        error_type=type(exc).__name__,
        path=request.url.path,
        exc_info=True,
    )

    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            'error': {
                'code': status.HTTP_500_INTERNAL_SERVER_ERROR,
                'message': 'Internal server error',
                'request_id': request_id,
            }
        },
    )
