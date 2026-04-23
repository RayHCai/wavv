"""Web search tool — search the web via Brave Search API."""

from __future__ import annotations

import logging
import os
from typing import Any

import httpx

from app.services.agent.tools.http_utils import http_request_with_retry

logger = logging.getLogger(__name__)

_BRAVE_API_URL = 'https://api.search.brave.com/res/v1/web/search'
_MAX_RESULTS = 20
_DEFAULT_TIMEOUT = 15
_MAX_RETRIES = 2
_RETRY_BACKOFF_BASE = 1.0  # seconds

# Brave API uses abbreviated freshness codes, not English words.
_FRESHNESS_MAP: dict[str, str] = {
    'day': 'pd',
    'week': 'pw',
    'month': 'pm',
    'year': 'py',
}

# Circuit breaker: disable after N consecutive failures
_CIRCUIT_BREAKER_THRESHOLD = 3
_consecutive_failures: int = 0
_circuit_open: bool = False

TOOL_SCHEMA: dict[str, Any] = {
    'name': 'web_search',
    'description': (
        'Search the web using Brave Search API. Returns structured search '
        'results with titles, URLs, descriptions, and relevance metadata. '
        'Use for regulatory research, statutory lookups, public records, '
        'and any external information not available in the document store.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['query'],
        'properties': {
            'query': {
                'type': 'string',
                'description': 'Search query — use natural-language questions for best results',
            },
            'count': {
                'type': 'integer',
                'description': 'Number of results to return (1-20)',
                'default': 5,
            },
            'freshness': {
                'type': 'string',
                'enum': ['day', 'week', 'month', 'year', 'none'],
                'description': 'Recency filter for results',
                'default': 'none',
            },
            'site_filter': {
                'type': 'string',
                'description': 'Limit results to a specific domain (e.g. "irs.gov")',
                'default': '',
            },
        },
    },
}


def web_search(
    query: str,
    count: int = 5,
    freshness: str = 'none',
    site_filter: str = '',
    **_kwargs: Any,
) -> dict[str, Any]:
    """Execute a Brave web search and return structured results.

    Returns ``{results: [{title, url, description, age, domain}], total_count, query}``
    or ``{error}`` on failure.
    """
    global _consecutive_failures, _circuit_open  # noqa: PLW0603

    if _circuit_open:
        return {
            'error': (
                'Web search circuit breaker is open — too many consecutive failures. '
                'Web search is disabled for the remainder of this task.'
            ),
        }

    api_key = os.environ.get('BRAVE_SEARCH_API_KEY', '')
    if not api_key:
        return {'error': 'BRAVE_SEARCH_API_KEY not configured'}

    count = min(max(count, 1), _MAX_RESULTS)
    effective_query = f'site:{site_filter} {query}' if site_filter else query

    params: dict[str, Any] = {
        'q': effective_query,
        'count': count,
    }
    if freshness and freshness != 'none':
        params['freshness'] = _FRESHNESS_MAP.get(freshness, freshness)

    headers = {
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': api_key,
    }

    try:
        response = http_request_with_retry(
            'GET',
            _BRAVE_API_URL,
            max_retries=_MAX_RETRIES,
            backoff_base=_RETRY_BACKOFF_BASE,
            timeout=_DEFAULT_TIMEOUT,
            params=params,
            headers=headers,
        )
        data = response.json()

        web_results = data.get('web', {}).get('results', [])
        results = []
        for r in web_results[:count]:
            results.append(
                {
                    'title': r.get('title', ''),
                    'url': r.get('url', ''),
                    'description': r.get('description', ''),
                    'age': r.get('age', ''),
                    'domain': r.get('meta_url', {}).get('hostname', ''),
                }
            )

        # Success — reset circuit breaker
        _consecutive_failures = 0
        return {
            'results': results,
            'total_count': len(results),
            'query': query,
        }

    except httpx.HTTPStatusError as exc:
        last_error = f'Brave API error: {exc.response.status_code}'
    except httpx.TimeoutException:
        last_error = f'Brave search timed out after {_DEFAULT_TIMEOUT}s'
    except Exception as exc:
        logger.warning('Web search failed: %s', exc, exc_info=True)
        last_error = f'Web search failed: {exc}'

    # All retries exhausted — update circuit breaker
    _consecutive_failures += 1
    if _consecutive_failures >= _CIRCUIT_BREAKER_THRESHOLD:
        _circuit_open = True
        logger.warning(
            'Web search circuit breaker OPEN after %d consecutive failures',
            _consecutive_failures,
        )

    return {'error': last_error}
