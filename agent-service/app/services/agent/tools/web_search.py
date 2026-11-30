"""Web search tool — search the web via Brave Search API."""

from __future__ import annotations

import logging
import os
from typing import Any

from app.services.agent.tools.http_utils import (
    CircuitBreaker,
    clamp,
    handle_http_error,
    http_request_with_retry,
)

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

_breaker = CircuitBreaker(threshold=3)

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
    breaker: CircuitBreaker | None = None,
    **_kwargs: Any,
) -> dict[str, Any]:
    """Execute a Brave web search and return structured results.

    Returns ``{results: [{title, url, description, age, domain}], total_count, query}``
    or ``{error}`` on failure.

    When *breaker* is provided it is used for per-task circuit breaking;
    otherwise the module-level ``_breaker`` is used (standalone / test usage).
    """
    if breaker is None:
        breaker = _breaker
    if breaker.is_open:
        return {
            'error': (
                'Web search circuit breaker is open — too many consecutive failures. '
                'Web search is disabled for the remainder of this task.'
            ),
        }

    api_key = os.environ.get('BRAVE_SEARCH_API_KEY', '')
    if not api_key:
        return {'error': 'BRAVE_SEARCH_API_KEY not configured'}

    count = int(clamp(count, 1, _MAX_RESULTS))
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

        breaker.record_success()
        return {
            'results': results,
            'total_count': len(results),
            'query': query,
        }

    except Exception as exc:
        last_error = handle_http_error(
            exc, context='Web search', timeout_val=_DEFAULT_TIMEOUT
        )

    breaker.record_failure()
    if breaker.is_open:
        logger.warning(
            'Web search circuit breaker OPEN after %d consecutive failures',
            breaker.consecutive_failures,
        )

    return {'error': last_error}
