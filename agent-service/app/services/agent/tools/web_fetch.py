"""Fetch and extract content from web URLs — HTML via trafilatura, PDF via pymupdf4llm."""

from __future__ import annotations

import logging
import re
import tempfile
from pathlib import Path as _Path
from typing import Any
from urllib.parse import urljoin

import httpx

from app.services.agent.tools.http_utils import (
    http_request_with_retry,
    validate_url_scheme,
)

logger = logging.getLogger(__name__)

_MAX_RETRIES = 2
_RETRY_BACKOFF = 1.0

_MAX_RESPONSE_SIZE = 5_242_880  # 5 MB
_DEFAULT_TIMEOUT = 30
_MAX_EXTRACTED_CHARS = 50_000
_PDF_LINK_PATTERNS = [
    re.compile(r'href=["\']([^"\']*\.pdf)["\']', re.IGNORECASE),
    re.compile(r'href=["\']([^"\']*type=pdf[^"\']*)["\']', re.IGNORECASE),
]

TOOL_SCHEMA: dict[str, Any] = {
    'name': 'web_fetch',
    'description': (
        'Fetch a web page or PDF and extract clean text content. '
        'Handles HTML pages (extracts main content, strips boilerplate) '
        'and PDF documents. Also discovers PDF links on HTML pages. '
        'Use after web_search to retrieve full content from a result URL.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['url'],
        'properties': {
            'url': {
                'type': 'string',
                'description': 'URL to fetch (must include scheme)',
            },
            'extract_pdf_links': {
                'type': 'boolean',
                'description': 'If true, also return PDF links found on the page',
                'default': False,
            },
            'max_chars': {
                'type': 'integer',
                'description': 'Maximum characters of extracted text to return',
                'default': 50000,
            },
        },
    },
}


def web_fetch(
    url: str,
    extract_pdf_links: bool = False,
    max_chars: int = 50_000,
    **_kwargs: Any,
) -> dict[str, Any]:
    """Fetch URL and extract clean text content.

    Returns ``{content, content_type, url, char_count, pdf_links?}``
    or ``{error}``.
    """
    url_err = validate_url_scheme(url)
    if url_err:
        return {'error': url_err}

    max_chars = min(max_chars, _MAX_EXTRACTED_CHARS)

    try:
        response = http_request_with_retry(
            'GET',
            url,
            max_retries=_MAX_RETRIES,
            backoff_base=_RETRY_BACKOFF,
            timeout=_DEFAULT_TIMEOUT,
            retry_on_timeout=True,
            retry_on_connect_error=True,
            client_kwargs={
                'follow_redirects': True,
                'headers': {'User-Agent': 'WavvAgent/1.0'},
            },
        )

        content_type = response.headers.get('content-type', '').lower()
        raw_bytes = response.content

        if len(raw_bytes) > _MAX_RESPONSE_SIZE:
            raw_bytes = raw_bytes[:_MAX_RESPONSE_SIZE]

        # Route to appropriate extractor
        if 'application/pdf' in content_type or url.lower().endswith('.pdf'):
            text = _extract_pdf(raw_bytes)
        else:
            text = _extract_html(raw_bytes, response.text)

        if len(text) > max_chars:
            text = text[:max_chars] + '\n... [truncated]'

        result: dict[str, Any] = {
            'content': text,
            'content_type': 'pdf' if 'pdf' in content_type else 'html',
            'url': str(response.url),
            'char_count': len(text),
        }

        if extract_pdf_links and 'pdf' not in content_type:
            result['pdf_links'] = _find_pdf_links(response.text, str(response.url))

        return result  # noqa: TRY300

    except httpx.HTTPStatusError as exc:
        return {'error': f'HTTP {exc.response.status_code}: {url}'}
    except httpx.TimeoutException:
        return {'error': f'Fetch timed out after {_DEFAULT_TIMEOUT}s'}
    except httpx.ConnectError as exc:
        logger.warning('Web fetch connect error: %s', exc)
        return {'error': f'Connection failed: {exc}'}
    except Exception as exc:
        logger.warning('Web fetch failed: %s', exc, exc_info=True)
        return {'error': f'Fetch failed: {exc}'}


def _extract_html(raw_bytes: bytes, fallback_text: str) -> str:
    """Extract main content from HTML using trafilatura."""
    try:
        import trafilatura

        result = trafilatura.extract(
            raw_bytes,
            include_links=False,
            include_tables=True,
            include_comments=False,
            favor_recall=True,
        )
        if result:
            return result
    except Exception:
        logger.debug('trafilatura extraction failed, using fallback', exc_info=True)

    # Fallback: strip tags naively
    fallback = re.sub(r'<[^>]+>', ' ', fallback_text)
    return re.sub(r'\s+', ' ', fallback).strip()


def _extract_pdf(raw_bytes: bytes) -> str:
    """Extract text from PDF bytes using pymupdf4llm."""
    try:
        import pymupdf4llm

        with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as f:
            f.write(raw_bytes)
            tmp_path = f.name

        try:
            return pymupdf4llm.to_markdown(tmp_path)
        finally:
            _Path(tmp_path).unlink()
    except Exception:
        logger.debug(
            'pymupdf4llm extraction failed, trying pypdf fallback', exc_info=True
        )

    # Fallback to pypdf (already in requirements)
    try:
        import io

        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(raw_bytes))
        pages = [page.extract_text() or '' for page in reader.pages]
        return '\n\n'.join(pages)
    except Exception:
        return '[PDF extraction failed]'


def _find_pdf_links(html: str, base_url: str) -> list[str]:
    """Discover PDF links from HTML content."""
    links: set[str] = set()
    for pattern in _PDF_LINK_PATTERNS:
        for match in pattern.finditer(html):
            href = match.group(1)
            full_url = urljoin(base_url, href)
            links.add(full_url)
    return sorted(links)[:10]  # cap at 10 PDF links
