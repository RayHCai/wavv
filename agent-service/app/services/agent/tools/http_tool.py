"""HTTP call tool — make HTTP requests to external URLs."""

from __future__ import annotations

import logging
from typing import Any

import httpx

from app.services.agent.tools.http_utils import validate_url_scheme

logger = logging.getLogger(__name__)

# Response body size limit (1 MB)
_MAX_RESPONSE_SIZE = 1_048_576

TOOL_SCHEMA: dict[str, Any] = {
    'name': 'http_call',
    'description': (
        'Make an HTTP request to an external URL. '
        'Supports GET, POST, PUT, and DELETE methods. '
        'Returns the response status code, headers, and body.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['method', 'url'],
        'properties': {
            'method': {
                'type': 'string',
                'enum': ['GET', 'POST', 'PUT', 'DELETE'],
                'description': 'HTTP method',
            },
            'url': {
                'type': 'string',
                'description': 'Target URL (must include scheme)',
            },
            'headers': {
                'type': 'object',
                'description': 'Optional request headers',
                'default': {},
            },
            'body': {
                'type': 'string',
                'description': 'Optional request body (for POST/PUT)',
                'default': '',
            },
            'timeout': {
                'type': 'integer',
                'description': 'Request timeout in seconds',
                'default': 30,
            },
        },
    },
}


def http_call(
    method: str,
    url: str,
    headers: dict[str, str] | None = None,
    body: str | None = None,
    timeout: int = 30,
) -> dict[str, Any]:
    """Execute an HTTP request and return structured result.

    Returns ``{status_code, headers, body}`` or ``{error}`` on failure.
    """
    method = method.upper()
    if method not in ('GET', 'POST', 'PUT', 'DELETE'):
        return {'error': f'Unsupported HTTP method: {method}'}

    # Basic URL validation
    url_err = validate_url_scheme(url)
    if url_err:
        return {'error': url_err}

    # Clamp timeout
    timeout = min(max(timeout, 1), 120)

    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            response = client.request(
                method=method,
                url=url,
                headers=headers or {},
                content=body if body and method in ('POST', 'PUT') else None,
            )

            # Limit response body size
            body_text = response.text
            if len(body_text) > _MAX_RESPONSE_SIZE:
                body_text = (
                    body_text[:_MAX_RESPONSE_SIZE]
                    + f'\n... [truncated at {_MAX_RESPONSE_SIZE:,} chars]'
                )

            return {
                'status_code': response.status_code,
                'headers': dict(response.headers),
                'body': body_text,
            }

    except httpx.TimeoutException:
        return {'error': f'Request timed out after {timeout}s'}
    except httpx.ConnectError as exc:
        return {'error': f'Connection failed: {exc}'}
    except Exception as exc:
        logger.warning('HTTP call failed: %s', exc, exc_info=True)
        return {'error': f'HTTP request failed: {exc}'}
