"""
Celery task definitions for the crawler service.

Tasks:
  - crawl_site: Accepts a crawl cycle payload; placeholder for scraping logic.
  - poll_sources: Periodic task (beat schedule) that checks Core API for sources
                  due for crawling and dispatches crawl_site tasks.
"""

import asyncio
import xml.etree.ElementTree as ET
from datetime import UTC, datetime

import httpx
import structlog

from app.services.celery_app import celery_app
from app.services.constants import TIER_INTERVALS
from app.services.core_api_client import CoreAPIClient
from app.services.cycle_dispatch import create_cycle_and_dispatch, has_running_cycle
from app.services.feed_parser import has_entries_since
from app.utils.xml_helpers import (
    FEED_TIMEOUT,
    has_urls_modified_since,
    parse_iso,
)

logger = structlog.get_logger()


# ── Tier / feed-delta helpers ──────────────────────────────────────────────────


def _is_due(crawl_tier: str, last_crawl_cycle_at: str | None) -> bool:
    """Return True if enough time has elapsed for the source's tier schedule."""
    if last_crawl_cycle_at is None:
        return True  # never crawled -> due immediately

    interval = TIER_INTERVALS.get(crawl_tier)
    if interval is None:
        return False  # AD_HOC or unknown tier -> not scheduled

    last_crawl = parse_iso(last_crawl_cycle_at)
    if last_crawl is None:
        return True  # unparseable date -> treat as due
    return datetime.now(tz=UTC) - last_crawl > interval


async def _detect_feed_delta(
    feed_urls: list[str],
    sitemap_url: str | None,
    last_crawl_cycle_at: str | None,
) -> bool:
    """
    Check RSS/Atom feeds and sitemap for content newer than the last crawl.

    Returns True if any feed entry or sitemap URL has been modified since
    lastCrawlCycleAt, indicating a delta that should trigger an early crawl.
    """
    if last_crawl_cycle_at is None:
        return False  # no baseline to compare against

    cutoff = parse_iso(last_crawl_cycle_at)
    if cutoff is None:
        return False

    urls_to_check: list[tuple[str, str]] = [(url, 'feed') for url in (feed_urls or [])]
    if sitemap_url:
        urls_to_check.append((sitemap_url, 'sitemap'))

    if not urls_to_check:
        return False

    async with httpx.AsyncClient(timeout=FEED_TIMEOUT) as client:
        for url, url_type in urls_to_check:
            try:
                resp = await client.get(url, follow_redirects=True)
                resp.raise_for_status()

                if url_type == 'feed' and _parse_feed_for_delta(resp.text, cutoff):
                    logger.info('feed_delta_detected', url=url)
                    return True
                if url_type == 'sitemap' and _parse_sitemap_for_delta(
                    resp.text, cutoff
                ):
                    logger.info('sitemap_delta_detected', url=url)
                    return True
            except Exception:
                logger.warning(
                    'feed_delta_check_failed',
                    url=url,
                    url_type=url_type,
                    exc_info=True,
                )

    return False


def _parse_feed_for_delta(xml_text: str, cutoff: datetime) -> bool:
    """Parse an RSS/Atom feed and return True if any entry is newer than *cutoff*."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return False
    return has_entries_since(root, cutoff)


def _parse_sitemap_for_delta(xml_text: str, cutoff: datetime) -> bool:
    """Parse a sitemap XML and return True if any URL was modified after *cutoff*."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return False
    return has_urls_modified_since(root, cutoff)


# ── Celery tasks ───────────────────────────────────────────────────────────────


@celery_app.task(name='tasks.crawl_site', bind=True, max_retries=3)
def crawl_site(
    self,
    cycle_id: str,
    source_id: str,
    triggered_by: str,
    budget_max_pages: int,
) -> dict:
    """
    Main crawl task for a single CrawlCycle.

    1. Fetch the CrawlSource config from the Core API.
    2. Hand off to :class:`CrawlWorker` for BFS traversal, URL
       classification, staleness detection, and metric reporting.

    Args:
        cycle_id: The CrawlCycle ID created in the Core API.
        source_id: The CrawlSource ID to crawl.
        triggered_by: Who/what triggered this cycle.
        budget_max_pages: Maximum pages to visit.

    Returns:
        Summary dict with cycle_id, metrics, and status.
    """
    logger.info(
        'crawl_site_started',
        cycle_id=cycle_id,
        source_id=source_id,
        triggered_by=triggered_by,
        budget_max_pages=budget_max_pages,
        task_id=self.request.id,
    )

    result = asyncio.run(_execute_crawl(cycle_id, source_id, budget_max_pages))

    logger.info(
        'crawl_site_completed',
        cycle_id=cycle_id,
        source_id=source_id,
        pages_visited=result.get('pages_visited', 0),
    )

    return result


async def _execute_crawl(cycle_id: str, source_id: str, budget_max_pages: int) -> dict:
    """Fetch source config and run the CrawlWorker."""
    from app.services.crawler import CrawlWorker

    client = CoreAPIClient()

    # Fetch the full CrawlSource configuration.
    sources_resp = await client.get('/api/v1/internal/crawler')
    sources: list[dict] = sources_resp.get('data', [])

    source_config = next((s for s in sources if s['id'] == source_id), None)
    if source_config is None:
        logger.error('crawl_source_not_found', source_id=source_id)
        return {
            'cycle_id': cycle_id,
            'source_id': source_id,
            'status': 'failed',
            'error': 'source_not_found',
        }

    worker = CrawlWorker(
        cycle_id=cycle_id,
        source_id=source_id,
        source_config=source_config,
        budget_max_pages=budget_max_pages,
    )
    return await worker.execute()


@celery_app.task(name='tasks.poll_sources', bind=True)
def poll_sources(self) -> dict:
    """
    Periodic scheduler task -- runs every 15 minutes via Celery Beat.

    Queries the Core API for CrawlSources that are due for a new cycle
    (based on their crawlTier schedule) and dispatches crawl_site tasks.

    Returns:
        Summary dict with number of cycles dispatched.
    """
    logger.info('poll_sources_started', task_id=self.request.id)

    dispatched = asyncio.run(_poll_and_dispatch())

    logger.info('poll_sources_completed', cycles_dispatched=dispatched)

    return {
        'status': 'completed',
        'cycles_dispatched': dispatched,
    }


async def _poll_and_dispatch() -> int:
    """
    Fetch all CrawlSources from the Core API, evaluate scheduling rules,
    and dispatch ``crawl_site`` tasks for sources that are due.

    Returns:
        Number of crawl cycles dispatched.
    """
    client = CoreAPIClient()

    logger.info('poll_sources_fetching_sources')
    response = await client.get('/api/v1/internal/crawler')
    sources: list[dict] = response.get('data', [])
    logger.info('poll_sources_fetched', total_sources=len(sources))

    dispatched = 0

    for source in sources:
        source_id = source['id']
        source_name = source.get('name', source_id)

        try:
            # Step 1: skip suspended sources
            if source.get('suspended'):
                logger.debug('poll_skip_suspended', source=source_name)
                continue

            # Step 3: check tier schedule
            is_due = _is_due(source['crawlTier'], source.get('lastCrawlCycleAt'))

            # Step 4: if not due by tier, check feed/sitemap delta
            is_feed_delta = False
            if not is_due:
                is_feed_delta = await _detect_feed_delta(
                    source.get('feedUrls', []),
                    source.get('sitemapUrl'),
                    source.get('lastCrawlCycleAt'),
                )
                if not is_feed_delta:
                    logger.debug('poll_skip_not_due', source=source_name)
                    continue

            # Step 2: check for already-running cycle
            if await has_running_cycle(client, source_id):
                logger.debug('poll_skip_running_cycle', source=source_name)
                continue

            # Enqueue: create CrawlCycle -> dispatch task
            triggered_by = (
                'feed_delta'
                if is_feed_delta
                else f'scheduler:{source["crawlTier"].lower()}'
            )

            result = await create_cycle_and_dispatch(
                client,
                source_id,
                triggered_by,
                source['maxNewPagesPerCycle'],
            )

            dispatched += 1
            logger.info(
                'poll_cycle_dispatched',
                source=source_name,
                cycle_id=result['cycle_id'],
                triggered_by=triggered_by,
            )

        except Exception:
            logger.exception(
                'poll_source_failed',
                source=source_name,
                source_id=source_id,
            )

    return dispatched
