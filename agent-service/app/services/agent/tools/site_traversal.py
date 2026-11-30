"""Bounded site traversal — crawl pages within a domain up to a depth and budget limit."""

from __future__ import annotations

import logging
import re
import time
from collections import deque
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from app.services.agent.tools.http_utils import clamp, validate_url_or_error

logger = logging.getLogger(__name__)

_DEFAULT_MAX_DEPTH = 3
_DEFAULT_MAX_PAGES = 4
_MAX_PAGES_CAP = 8
_DEFAULT_TIMEOUT = 20
_MAX_PAGE_CHARS = 30_000
_RATE_LIMIT_DELAY = 0.1  # seconds between fetches
_WALL_CLOCK_TIMEOUT = 120  # seconds total for entire traversal

TOOL_SCHEMA: dict[str, Any] = {
    'name': 'site_traverse',
    'description': (
        'Crawl pages within a single domain starting from a URL. '
        'Follows links up to a depth limit and fetch budget. '
        'Returns extracted text from each visited page. '
        'Use when a single page does not contain all needed information '
        'and you need to explore related pages on the same site.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['start_url'],
        'properties': {
            'start_url': {
                'type': 'string',
                'description': 'Starting URL to crawl from',
            },
            'max_depth': {
                'type': 'integer',
                'description': 'Maximum link depth to follow (1-3)',
                'default': 2,
            },
            'max_pages': {
                'type': 'integer',
                'description': 'Maximum total pages to fetch (1-8)',
                'default': 4,
            },
            'url_pattern': {
                'type': 'string',
                'description': 'Regex pattern — only follow links whose URLs match this pattern',
                'default': '',
            },
            'content_keywords': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Only include pages containing at least one of these keywords',
                'default': [],
            },
        },
    },
}


def site_traverse(  # noqa: PLR0915
    start_url: str,
    max_depth: int = 2,
    max_pages: int = 4,
    url_pattern: str = '',
    content_keywords: list[str] | None = None,
    **_kwargs: Any,
) -> dict[str, Any]:
    """BFS-crawl pages within a domain, returning extracted content.

    Returns ``{pages: [{url, title, content, depth}], pages_fetched, pages_skipped}``.
    """
    url_err = validate_url_or_error(start_url)
    if url_err:
        return url_err

    max_depth = int(clamp(max_depth, 1, _DEFAULT_MAX_DEPTH))
    max_pages = int(clamp(max_pages, 1, _MAX_PAGES_CAP))
    content_keywords = content_keywords or []

    start_domain = urlparse(start_url).netloc
    url_re = re.compile(url_pattern) if url_pattern else None

    visited: set[str] = set()
    pages: list[dict[str, Any]] = []
    skipped = 0

    # BFS queue: (url, depth)
    queue: deque[tuple[str, int]] = deque([(start_url, 0)])

    # Import fetch helpers from web_fetch module
    from app.services.agent.tools.web_fetch import _extract_html

    wall_clock_start = time.monotonic()

    with httpx.Client(
        timeout=_DEFAULT_TIMEOUT,
        follow_redirects=True,
        headers={'User-Agent': 'WavvAgent/1.0'},
    ) as client:
        while queue and len(pages) < max_pages:
            # Wall-clock timeout check
            elapsed = time.monotonic() - wall_clock_start
            if elapsed > _WALL_CLOCK_TIMEOUT:
                logger.info('Site traversal wall-clock timeout after %.1fs', elapsed)
                break

            url, depth = queue.popleft()
            normalized = _normalize_url(url)

            if normalized in visited:
                continue
            visited.add(normalized)

            # Domain check
            if urlparse(url).netloc != start_domain:
                skipped += 1
                continue

            # URL pattern filter
            if url_re and not url_re.search(url):
                skipped += 1
                continue

            # Rate limiting between fetches
            if pages:
                time.sleep(_RATE_LIMIT_DELAY)

            try:
                response = client.get(url)
                response.raise_for_status()
            except Exception:
                skipped += 1
                continue

            content_type = response.headers.get('content-type', '').lower()
            if 'text/html' not in content_type:
                skipped += 1
                continue

            text = _extract_html(response.content, response.text)
            if not text:
                skipped += 1
                continue

            # Keyword filter
            if content_keywords:
                text_lower = text.lower()
                if not any(kw.lower() in text_lower for kw in content_keywords):
                    skipped += 1
                    continue

            # Truncate page content
            if len(text) > _MAX_PAGE_CHARS:
                text = text[:_MAX_PAGE_CHARS] + '\n... [truncated]'

            title = _extract_title(response.text)
            pages.append(
                {
                    'url': str(response.url),
                    'title': title,
                    'content': text,
                    'depth': depth,
                }
            )

            # Discover links for deeper traversal
            if depth < max_depth:
                links = _extract_links(response.text, str(response.url))
                for link in links:
                    if _normalize_url(link) not in visited:
                        queue.append((link, depth + 1))

    return {
        'pages': pages,
        'pages_fetched': len(pages),
        'pages_skipped': skipped,
        'domain': start_domain,
    }


def _normalize_url(url: str) -> str:
    """Normalize a URL for dedup (strip fragment, trailing slash)."""
    parsed = urlparse(url)
    path = parsed.path.rstrip('/')
    return f'{parsed.scheme}://{parsed.netloc}{path}'


def _extract_links(html: str, base_url: str) -> list[str]:
    """Extract all href links from HTML."""
    links = []
    for match in re.finditer(r'href=["\']([^"\'#]+)["\']', html):
        href = match.group(1)
        if href.startswith(('javascript:', 'mailto:', 'tel:')):
            continue
        full = urljoin(base_url, href)
        links.append(full)
    return links


def _extract_title(html: str) -> str:
    """Extract the <title> from HTML."""
    match = re.search(r'<title[^>]*>([^<]+)</title>', html, re.IGNORECASE)
    return match.group(1).strip() if match else ''
