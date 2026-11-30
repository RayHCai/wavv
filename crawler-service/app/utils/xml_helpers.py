"""Shared XML and date-parsing helpers for sitemap and feed processing."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime

from app.utils.datetime_helpers import ensure_utc_aware

# XML namespace constants.
SITEMAP_NS = 'http://www.sitemaps.org/schemas/sitemap/0.9'
ATOM_NS = 'http://www.w3.org/2005/Atom'

# Default timeout for fetching feeds and sitemaps.
FEED_TIMEOUT = 15


def parse_rfc2822(date_str: str) -> datetime | None:
    """Parse an RFC 2822 date string (RSS ``pubDate``)."""
    try:
        dt = parsedate_to_datetime(date_str)
    except Exception:
        return None
    return ensure_utc_aware(dt)


def parse_iso(date_str: str) -> datetime | None:
    """Parse an ISO 8601 date string (Atom / sitemap ``lastmod``)."""
    try:
        dt = datetime.fromisoformat(date_str)
    except Exception:
        return None
    return ensure_utc_aware(dt)


# ── Namespace-aware XML helpers ──────────────────────────────────────────────


def findtext_ns(element: ET.Element, ns: str, tag: str) -> str | None:
    """Find element text trying namespaced tag first, then bare tag."""
    text = element.findtext(f'{{{ns}}}{tag}')
    return text if text is not None else element.findtext(tag)


def extract_loc_lastmod(
    root: ET.Element,
    parent_tag: str,
    ns: str = SITEMAP_NS,
) -> list[tuple[str, datetime | None]]:
    """Extract ``(loc, lastmod)`` pairs from sitemap ``<url>`` or ``<sitemap>`` elements.

    Handles both namespaced and non-namespaced child elements via
    :func:`findtext_ns`.
    """
    results: list[tuple[str, datetime | None]] = []
    for elem in root.iter(f'{{{ns}}}{parent_tag}'):
        loc = findtext_ns(elem, ns, 'loc')
        if not loc:
            continue
        lastmod_text = findtext_ns(elem, ns, 'lastmod')
        lastmod = parse_iso(lastmod_text) if lastmod_text else None
        results.append((loc.strip(), lastmod))
    return results


def has_urls_modified_since(root: ET.Element, cutoff: datetime) -> bool:
    """Return True if any ``<url>`` in the sitemap has ``lastmod`` after *cutoff*."""
    return any(
        lm is not None and lm > cutoff for _, lm in extract_loc_lastmod(root, 'url')
    )
