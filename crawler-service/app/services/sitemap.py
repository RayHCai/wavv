"""
Sitemap discovery and recursive resolution.

Discovery sequence:
  1. Parse robots.txt for ``Sitemap:`` directives.
  2. Try convention URLs: /sitemap.xml, /sitemap_index.xml, /sitemap/sitemap.xml.
  3. Validate XML root element is ``<sitemapindex>`` or ``<urlset>``.

Resolution:
  - If root is ``<sitemapindex>``, enumerate child ``<sitemap>`` entries and recurse.
  - Returns ``list[tuple[str, datetime | None]]`` of ``(url, lastmod)`` pairs.
"""

import xml.etree.ElementTree as ET
from datetime import datetime

import httpx
import structlog

from app.services.frontier import DiscoverySource, FrontierItem
from app.utils.xml_helpers import SITEMAP_NS, extract_loc_lastmod

logger = structlog.get_logger()

# Convention locations to try when robots.txt yields nothing.
_CONVENTION_PATHS = (
    '/sitemap.xml',
    '/sitemap_index.xml',
    '/sitemap/sitemap.xml',
)

_FETCH_TIMEOUT = 20


# ── Discovery ────────────────────────────────────────────────────────────────


async def discover_sitemap(
    domain: str,
    http: httpx.AsyncClient,
) -> str | None:
    """Attempt to find a sitemap URL for *domain*.

    Returns the validated sitemap URL on success, ``None`` if not found.
    """
    base_url = f'https://{domain}'

    # 1. Parse robots.txt for Sitemap: directives.
    sitemap_urls = await _parse_robots_txt(base_url, http)
    for url in sitemap_urls:
        if await _validate_sitemap_url(url, http):
            logger.info('sitemap_discovered_via_robots', domain=domain, url=url)
            return url

    # 2. Try convention URLs.
    for path in _CONVENTION_PATHS:
        url = f'{base_url}{path}'
        if await _validate_sitemap_url(url, http):
            logger.info('sitemap_discovered_via_convention', domain=domain, url=url)
            return url

    logger.info('sitemap_not_found', domain=domain)
    return None


async def _parse_robots_txt(
    base_url: str,
    http: httpx.AsyncClient,
) -> list[str]:
    """Fetch robots.txt and extract ``Sitemap:`` directive URLs."""
    try:
        resp = await http.get(
            f'{base_url}/robots.txt',
            follow_redirects=True,
            timeout=_FETCH_TIMEOUT,
        )
        if resp.status_code != 200:
            return []
    except Exception:
        logger.debug('robots_txt_fetch_failed', base_url=base_url, exc_info=True)
        return []

    urls: list[str] = []
    for line in resp.text.splitlines():
        stripped = line.strip()
        if stripped.lower().startswith('sitemap:'):
            url = stripped.split(':', 1)[1].strip()
            if url:
                urls.append(url)
    return urls


async def _validate_sitemap_url(
    url: str,
    http: httpx.AsyncClient,
) -> bool:
    """Fetch the URL and verify it returns valid sitemap XML."""
    try:
        resp = await http.get(url, follow_redirects=True, timeout=_FETCH_TIMEOUT)
        if resp.status_code != 200:
            return False
    except Exception:
        return False

    # Must be XML with <sitemapindex> or <urlset> root.
    try:
        root = ET.fromstring(resp.text)
    except ET.ParseError:
        return False

    return _is_valid_sitemap_root(root)


def _is_valid_sitemap_root(root: ET.Element) -> bool:
    """Return True if *root* is a ``<sitemapindex>`` or ``<urlset>`` element."""
    tag = root.tag
    return tag in (
        f'{{{SITEMAP_NS}}}sitemapindex',
        f'{{{SITEMAP_NS}}}urlset',
        'sitemapindex',
        'urlset',
    )


# ── Recursive resolution ────────────────────────────────────────────────────


async def resolve_sitemap(
    sitemap_url: str,
    http: httpx.AsyncClient,
    *,
    last_crawl_at: datetime | None = None,
    lastmod_reliable: bool | None = None,
) -> list[FrontierItem]:
    """Recursively resolve a sitemap and return :class:`FrontierItem` list.

    If *lastmod_reliable* is ``True`` and *last_crawl_at* is provided, child
    sitemaps whose ``<lastmod>`` predates *last_crawl_at* are skipped, and
    individual ``<url>`` entries are filtered the same way.

    If *lastmod_reliable* is ``False`` (or ``None``), all URLs are returned
    and change detection relies on content-hash comparison downstream.
    """
    items: list[FrontierItem] = []
    await _resolve_recursive(
        sitemap_url,
        http,
        items,
        last_crawl_at=last_crawl_at,
        lastmod_reliable=lastmod_reliable,
        depth=0,
    )
    logger.info(
        'sitemap_resolved',
        sitemap_url=sitemap_url,
        total_urls=len(items),
    )
    return items


async def _resolve_recursive(
    url: str,
    http: httpx.AsyncClient,
    items: list[FrontierItem],
    *,
    last_crawl_at: datetime | None,
    lastmod_reliable: bool | None,
    depth: int,
    max_depth: int = 5,
) -> None:
    """Fetch and parse a sitemap URL, recursing into sitemapindex children."""
    if depth > max_depth:
        logger.warning('sitemap_max_depth_exceeded', url=url, depth=depth)
        return

    root = await _fetch_sitemap_xml(url, http)
    if root is None:
        return

    tag = root.tag

    # <sitemapindex> — recurse into child <sitemap> entries.
    if tag in (f'{{{SITEMAP_NS}}}sitemapindex', 'sitemapindex'):
        children = _extract_child_sitemaps(root)
        for child_url, child_lastmod in children:
            # Skip stale child sitemaps when lastmod is trustworthy.
            if (
                lastmod_reliable is True
                and last_crawl_at is not None
                and child_lastmod is not None
                and child_lastmod <= last_crawl_at
            ):
                logger.debug(
                    'sitemap_child_skipped_stale',
                    child_url=child_url,
                    child_lastmod=child_lastmod.isoformat(),
                )
                continue

            await _resolve_recursive(
                child_url,
                http,
                items,
                last_crawl_at=last_crawl_at,
                lastmod_reliable=lastmod_reliable,
                depth=depth + 1,
                max_depth=max_depth,
            )
        return

    # <urlset> — extract individual URL entries.
    if tag in (f'{{{SITEMAP_NS}}}urlset', 'urlset'):
        url_entries = _extract_urls_from_urlset(root)
        for loc, lastmod in url_entries:
            # Filter by lastmod when trustworthy.
            if (
                lastmod_reliable is True
                and last_crawl_at is not None
                and lastmod is not None
                and lastmod <= last_crawl_at
            ):
                continue

            items.append(
                FrontierItem(
                    url=loc,
                    discovery_source=DiscoverySource.SITEMAP,
                    lastmod=lastmod,
                )
            )


async def _fetch_sitemap_xml(
    url: str,
    http: httpx.AsyncClient,
) -> ET.Element | None:
    """Fetch a sitemap URL and return the parsed XML root, or None on failure."""
    try:
        resp = await http.get(url, follow_redirects=True, timeout=_FETCH_TIMEOUT)
        if resp.status_code != 200:
            logger.warning('sitemap_fetch_http_error', url=url, status=resp.status_code)
            return None
    except Exception:
        logger.warning('sitemap_fetch_failed', url=url, exc_info=True)
        return None

    try:
        return ET.fromstring(resp.text)
    except ET.ParseError:
        logger.warning('sitemap_parse_failed', url=url)
        return None


def _extract_urls_from_urlset(
    root: ET.Element,
) -> list[tuple[str, datetime | None]]:
    """Extract ``(loc, lastmod)`` pairs from a ``<urlset>`` element."""
    return extract_loc_lastmod(root, 'url')


def _extract_child_sitemaps(
    root: ET.Element,
) -> list[tuple[str, datetime | None]]:
    """Extract ``(loc, lastmod)`` pairs from a ``<sitemapindex>`` element."""
    return extract_loc_lastmod(root, 'sitemap')
