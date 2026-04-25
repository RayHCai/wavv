"""
RSS 2.0 and Atom feed entry extraction.

Fetches configured feed URLs and returns structured :class:`FrontierItem`
entries for each content page discovered.  Supports date-based filtering
to return only entries published since a given cutoff.
"""

import xml.etree.ElementTree as ET
from datetime import datetime

import httpx
import structlog

from app.services.frontier import DiscoverySource, FrontierItem
from app.utils.xml_helpers import ATOM_NS, FEED_TIMEOUT, parse_iso, parse_rfc2822

logger = structlog.get_logger()


async def extract_feed_entries(
    feed_urls: list[str],
    http: httpx.AsyncClient,
    *,
    since: datetime | None = None,
) -> list[FrontierItem]:
    """Fetch all *feed_urls* and return :class:`FrontierItem` entries.

    For each feed:
      - Parse RSS 2.0: ``<item><link>`` + ``<pubDate>``
      - Parse Atom: ``<entry><link href>`` + ``<updated|published>``
      - Filter: include only entries with date after *since* (if provided).

    Returns:
        Combined list of frontier items from all feeds.
    """
    all_items: list[FrontierItem] = []

    for url in feed_urls:
        try:
            resp = await http.get(url, follow_redirects=True, timeout=FEED_TIMEOUT)
            resp.raise_for_status()
        except Exception:
            logger.warning('feed_fetch_failed', url=url, exc_info=True)
            continue

        try:
            root = ET.fromstring(resp.text)
        except ET.ParseError:
            logger.warning('feed_parse_failed', url=url)
            continue

        items = _parse_rss_entries(root, since) + _parse_atom_entries(root, since)
        logger.info('feed_entries_extracted', url=url, count=len(items))
        all_items.extend(items)

    return all_items


def _parse_rss_entries(
    root: ET.Element,
    since: datetime | None,
) -> list[FrontierItem]:
    """Parse RSS 2.0 ``<item>`` elements into frontier items."""
    items: list[FrontierItem] = []

    for item in root.iter('item'):
        link = item.findtext('link')
        if not link:
            continue
        link = link.strip()

        pub_date_text = item.findtext('pubDate')
        pub_date = parse_rfc2822(pub_date_text) if pub_date_text else None

        if since is not None and pub_date is not None and pub_date <= since:
            continue

        title = item.findtext('title')

        items.append(
            FrontierItem(
                url=link,
                discovery_source=DiscoverySource.FEED,
                lastmod=pub_date,
                anchor_text=title.strip() if title else None,
            )
        )

    return items


def _parse_atom_entries(
    root: ET.Element,
    since: datetime | None,
) -> list[FrontierItem]:
    """Parse Atom ``<entry>`` elements into frontier items."""
    items: list[FrontierItem] = []

    for entry in root.iter(f'{{{ATOM_NS}}}entry'):
        # Prefer <link rel="alternate"> or the first <link> with href.
        link_url: str | None = None
        for link_elem in entry.iter(f'{{{ATOM_NS}}}link'):
            href = link_elem.get('href')
            if not href:
                continue
            rel = link_elem.get('rel', 'alternate')
            if rel == 'alternate':
                link_url = href.strip()
                break
            if link_url is None:
                link_url = href.strip()

        if not link_url:
            continue

        # Prefer <updated>, fall back to <published>.
        entry_date: datetime | None = None
        for tag in ('updated', 'published'):
            date_text = entry.findtext(f'{{{ATOM_NS}}}{tag}')
            if date_text:
                entry_date = parse_iso(date_text)
                if entry_date is not None:
                    break

        if since is not None and entry_date is not None and entry_date <= since:
            continue

        title_elem = entry.findtext(f'{{{ATOM_NS}}}title')

        items.append(
            FrontierItem(
                url=link_url,
                discovery_source=DiscoverySource.FEED,
                lastmod=entry_date,
                anchor_text=title_elem.strip() if title_elem else None,
            )
        )

    return items


def has_entries_since(root: ET.Element, since: datetime) -> bool:
    """Return ``True`` if any RSS/Atom entry in *root* is newer than *since*.

    Uses early-exit iteration — avoids building a full :class:`FrontierItem`
    list when only a boolean delta check is needed.
    """
    # RSS 2.0: <item><pubDate>
    for item in root.iter('item'):
        pub_date_text = item.findtext('pubDate')
        if pub_date_text:
            pub_date = parse_rfc2822(pub_date_text)
            if pub_date and pub_date > since:
                return True

    # Atom: <entry><updated|published>
    for entry in root.iter(f'{{{ATOM_NS}}}entry'):
        for tag in ('updated', 'published'):
            date_text = entry.findtext(f'{{{ATOM_NS}}}{tag}')
            if date_text:
                parsed = parse_iso(date_text)
                if parsed and parsed > since:
                    return True

    return False
