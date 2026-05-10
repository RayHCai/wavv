"""
Crawl worker -- multi-strategy engine for a single CrawlCycle.

Supports five crawl strategies:
  - SITEMAP_FEED:  Direct-fetch URLs discovered via sitemap and/or RSS/Atom feeds.
  - FEED_ONLY:     Feed-discovered URLs plus shallow BFS supplement.
  - HYBRID:        Both sitemap resolution and full BFS for coverage baseline/audit.
  - HYBRID_FEED:   Full feed collection and BFS to establish feed coverage baseline.
  - BFS:           Breadth-first traversal from seed URLs (original behavior).

Strategy selection is automatic based on CrawlSource configuration.
"""

from __future__ import annotations

import asyncio
import hashlib
import random
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import PurePosixPath
from urllib.parse import urljoin, urlparse

import httpx
import structlog
from bs4 import BeautifulSoup

from app.core.config import settings
from app.services.classifier import (
    ClassifyAction,
    ClassifyDecision,
    classify_link,
    compute_deterministic_score,
    llm_classify,
)
from app.services.constants import TIER_INTERVALS
from app.services.core_api_client import CoreAPIClient
from app.services.exclusion_filter import should_exclude
from app.services.feed_parser import extract_feed_entries
from app.services.frontier import (
    DiscoverySource,
    FrontierItem,
    compute_priority,
    deduplicate_frontier,
)
from app.services.priority_queue import CrawlPriorityQueue
from app.services.sitemap import discover_sitemap, resolve_sitemap
from app.utils.datetime_helpers import now_utc_iso
from app.utils.xml_helpers import parse_iso

logger = structlog.get_logger()

# Report mid-cycle progress every N page visits.
_PROGRESS_INTERVAL = 50

# Map file extensions to MIME types for S3 upload.
_MIME_TYPES: dict[str, str] = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
    '.csv': 'text/csv',
    '.rtf': 'application/rtf',
    '.xml': 'application/xml',
    '.zip': 'application/zip',
    '.html': 'text/html',
    '.htm': 'text/html',
}

# Reverse mapping: Content-Type → file extension (for extensionless URLs).
_CONTENT_TYPE_EXTENSIONS: dict[str, str] = {v: k for k, v in _MIME_TYPES.items()}

# Estimated per-call cost for Haiku classification.
_LLM_COST_PER_CALL = 0.0003

# Max consecutive failures before marking a URL as DEAD.
_MAX_CONSECUTIVE_FAILS = 5

# Max depth for shallow BFS supplement in FEED_ONLY strategy.
_SHALLOW_BFS_MAX_DEPTH = 2

# Coverage ratio threshold below which a source stays on BFS.
_MIN_SITEMAP_COVERAGE = 0.7

# Feed coverage ratio threshold below which a source is downgraded to BFS.
_MIN_FEED_COVERAGE = 0.7

# Days before re-attempting sitemap discovery for sitemapNotAvailable sources.
_SITEMAP_REDISCOVERY_DAYS = 30


# ── Data classes ──────────────────────────────────────────────────────────────


@dataclass
class CrawlMetrics:
    """Mutable counters that map 1-to-1 onto CrawlCycle fields."""

    pages_visited: int = 0
    pages_skipped: int = 0
    navigation_urls_discovered: int = 0
    content_urls_discovered: int = 0
    content_urls_changed: int = 0
    content_urls_unchanged: int = 0
    deterministic_classifier_hits: int = 0
    llm_classifier_hits: int = 0
    llm_classifier_cost_usd: float = 0.0
    http_fetches: int = 0
    download_failures: int = 0
    low_confidence_classifications: int = 0
    rate_limit_delay_total_seconds: float = 0.0
    documents_uploaded: int = 0
    document_upload_failures: int = 0
    headless_fetches: int = 0
    headless_fallbacks: int = 0


@dataclass(order=False)
class QueueItem:
    """An item in the priority-based crawl queue.

    Items are ordered by ``priority`` (lower = processed first).
    Ties are broken lexicographically by URL for deterministic ordering.
    """

    url: str
    anchor_text: str | None = None
    parent_registry_id: str | None = None
    parent_url_type: str | None = None
    depth: int = 0
    priority: float = 0.0
    discovery_source: DiscoverySource = DiscoverySource.BFS

    def __lt__(self, other: QueueItem) -> bool:
        if self.priority != other.priority:
            return self.priority < other.priority
        return self.url < other.url


@dataclass
class FetchResponse:
    """Unified response shape for both HTTPX and Playwright fetches.

    Headers are normalized to lowercase keys on construction so that
    callers can do a simple ``resp.headers.get('content-type')`` without
    worrying about case.
    """

    status_code: int
    content: bytes
    text: str
    headers: dict[str, str]
    render_mode: str  # 'HTTP' or 'HEADLESS'

    def __post_init__(self) -> None:
        self.headers = {k.lower(): v for k, v in self.headers.items()}


# Binary extensions that should always be fetched via HTTP.
_BINARY_EXTENSIONS = frozenset(
    {
        '.pdf',
        '.docx',
        '.doc',
        '.xlsx',
        '.xls',
        '.csv',
        '.rtf',
        '.zip',
        '.tar',
        '.gz',
        '.rar',
        '.7z',
        '.png',
        '.jpg',
        '.jpeg',
        '.gif',
        '.svg',
        '.webp',
        '.ico',
        '.mp3',
        '.mp4',
        '.wav',
        '.avi',
        '.mov',
        '.webm',
        '.woff',
        '.woff2',
        '.ttf',
        '.eot',
    }
)


# ── Crawl worker ──────────────────────────────────────────────────────────────


class CrawlWorker:
    """
    Executes a single crawl cycle for one CrawlSource.

    Instantiated per-cycle inside the ``crawl_site`` Celery task.
    """

    def __init__(
        self,
        cycle_id: str,
        source_id: str,
        source_config: dict,
        budget_max_pages: int,
    ) -> None:
        self.cycle_id = cycle_id
        self.source_id = source_id
        self.source = source_config
        self.budget = budget_max_pages

        self.metrics = CrawlMetrics()
        self.api = CoreAPIClient()
        self.seen_urls: set[str] = set()
        self.queue: CrawlPriorityQueue[QueueItem] = CrawlPriorityQueue()

        self.domain: str = source_config['domain']
        self.crawl_delay: float = source_config.get('crawlDelaySeconds', 2)
        self.crawl_tier: str = source_config.get('crawlTier', 'WEEKLY')
        self.change_detected: bool = False
        self.started_at: datetime = datetime.now(tz=UTC)
        self.strategy: str = 'BFS'  # set by _select_strategy
        self.seed_health: dict[str, dict] = {}

        # Seed-path scoping: restrict crawl to URLs under the seed path prefixes.
        # If a seed URL is at the domain root (path = "/" or ""), no restriction.
        self._seed_path_prefixes: list[str] = []
        for seed in source_config.get('seedUrls', []):
            path = (
                urlparse(seed).path.rstrip('/')
                if not seed.startswith('/')
                else seed.rstrip('/')
            )
            if path:  # non-root → use as prefix
                self._seed_path_prefixes.append(path)

        # Playwright browser -- lazily initialised by _ensure_browser().
        self._playwright = None
        self._browser = None

    # ── Public entry point ────────────────────────────────────────────────────

    async def execute(self) -> dict:
        """Run the crawl using the appropriate strategy and return a summary."""
        logger.info(
            'crawl_worker_start',
            cycle_id=self.cycle_id,
            source=self.source.get('name'),
            budget=self.budget,
        )

        try:
            async with httpx.AsyncClient(
                timeout=30,
                follow_redirects=True,
                headers={
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'en-US,en;q=0.9',
                },
            ) as http:
                self._http = http

                # Auto-discover sitemap if not configured.
                await self._maybe_discover_sitemap()

                # Select strategy based on source configuration.
                self.strategy = self._select_strategy()
                logger.info(
                    'crawl_strategy_selected',
                    strategy=self.strategy,
                    source=self.source.get('name'),
                    has_sitemap=bool(self.source.get('sitemapUrl')),
                    has_feeds=bool(self.source.get('feedUrls')),
                    seed_path_prefixes=self._seed_path_prefixes or None,
                )

                dispatch = {
                    'SITEMAP_FEED': self._execute_sitemap_feed,
                    'FEED_ONLY': self._execute_feed_only,
                    'HYBRID': self._execute_hybrid,
                    'HYBRID_FEED': self._execute_hybrid_feed,
                    'BFS': self._execute_bfs,
                }
                await dispatch.get(self.strategy, self._execute_bfs)()

            await self._complete_cycle()

        except Exception:
            logger.exception('crawl_worker_failed', cycle_id=self.cycle_id)
            await self._fail_cycle()
            raise
        finally:
            await self._close_browser()

        return self._summary()

    # ── Strategy selection ─────────────────────────────────────────────────────

    def _select_strategy(self) -> str:
        """Determine the crawl strategy based on source configuration."""
        has_sitemap = bool(self.source.get('sitemapUrl'))
        has_feeds = bool(self.source.get('feedUrls'))
        coverage_ratio = self.source.get('sitemapCoverageRatio')
        feed_coverage_ratio = self.source.get('feedCoverageRatio')

        # First crawl with sitemap: run HYBRID to establish coverage baseline.
        if has_sitemap and coverage_ratio is None:
            return 'HYBRID'

        # Sitemap with known low coverage: fall back to BFS.
        if (
            has_sitemap
            and coverage_ratio is not None
            and coverage_ratio < _MIN_SITEMAP_COVERAGE
        ):
            return 'BFS'

        # Sitemap with good coverage.
        if has_sitemap:
            return 'SITEMAP_FEED'

        # Feeds only (no sitemap, or sitemap confirmed unavailable).
        if has_feeds and feed_coverage_ratio is None:
            return 'HYBRID_FEED'  # first crawl: calibrate feed coverage

        if has_feeds and feed_coverage_ratio < _MIN_FEED_COVERAGE:
            return 'BFS'  # low feed coverage: full BFS

        if has_feeds:
            return 'FEED_ONLY'  # good feed coverage

        return 'BFS'

    # ── Shared frontier processing ───────────────────────────────────────────

    async def _process_frontier_list(self, frontier: list[FrontierItem]) -> None:
        """Iterate over frontier items with rate limiting and progress reports."""
        for item in frontier:
            if self.metrics.pages_visited >= self.budget:
                break
            await self._process_frontier_item(item)

            if self.crawl_delay > 0:
                self.metrics.rate_limit_delay_total_seconds += self.crawl_delay
                await asyncio.sleep(self.crawl_delay)

            if (
                self.metrics.pages_visited > 0
                and self.metrics.pages_visited % _PROGRESS_INTERVAL == 0
            ):
                await self._report_progress()

    def _build_frontier(
        self,
        items: list[FrontierItem],
    ) -> list[FrontierItem]:
        """Deduplicate, seed-scope, and exclude items, returning a filtered frontier."""
        items = deduplicate_frontier(items)
        before = len(items)
        filtered = [
            item
            for item in items
            if not self._is_outside_seed_scope(item.url)
            and not should_exclude(item.url, self.source)
        ]
        scoped_out = before - len(filtered)
        if scoped_out > 0:
            logger.info(
                'frontier_seed_scope_filtered',
                total=before,
                kept=len(filtered),
                filtered_out=scoped_out,
                seed_prefixes=self._seed_path_prefixes,
            )
        return filtered

    async def _collect_sitemap_items(
        self,
        last_crawl_at: datetime | None,
    ) -> list[FrontierItem]:
        """Resolve sitemap URLs if configured."""
        sitemap_url = self.source.get('sitemapUrl')
        if not sitemap_url:
            return []
        lastmod_reliable = self.source.get('sitemapLastmodReliable')
        return await resolve_sitemap(
            sitemap_url,
            self._http,
            last_crawl_at=last_crawl_at,
            lastmod_reliable=lastmod_reliable,
        )

    async def _collect_feed_items(
        self,
        last_crawl_at: datetime | None,
    ) -> list[FrontierItem]:
        """Parse feed URLs if configured."""
        feed_urls = self.source.get('feedUrls', [])
        if not feed_urls:
            return []
        return await extract_feed_entries(
            feed_urls,
            self._http,
            since=last_crawl_at,
        )

    # ── Sitemap/Feed strategy ─────────────────────────────────────────────────

    async def _execute_sitemap_feed(self) -> None:
        """Crawl using sitemap and/or feed URLs as the primary frontier."""
        last_crawl_at = self._parse_last_crawl_at()

        items: list[FrontierItem] = []
        items.extend(await self._collect_sitemap_items(last_crawl_at))
        items.extend(await self._collect_feed_items(last_crawl_at))

        frontier = self._build_frontier(items)

        logger.info(
            'frontier_built',
            strategy='SITEMAP_FEED',
            total_urls=len(frontier),
            source=self.source.get('name'),
        )

        await self._process_frontier_list(frontier)

        # Fallback: if sitemap/feeds yielded nothing, directly visit seed URLs.
        if not frontier and self.metrics.pages_visited < self.budget:
            logger.info(
                'sitemap_feed_fallback_to_seeds',
                source=self.source.get('name'),
            )
            self._enqueue_seeds()
            await self._bfs_loop(max_depth=0)

    # ── Feed-only strategy ─────────────────────────────────────────────────────

    async def _execute_feed_only(self) -> None:
        """Crawl using feed URLs as the primary frontier, with shallow BFS supplement."""
        last_crawl_at = self._parse_last_crawl_at()
        items = await self._collect_feed_items(last_crawl_at)
        frontier = self._build_frontier(items)

        logger.info(
            'frontier_built',
            strategy='FEED_ONLY',
            feed_urls=len(frontier),
            source=self.source.get('name'),
        )

        await self._process_frontier_list(frontier)

        # Supplement with shallow BFS from seed URLs for older content.
        if self.metrics.pages_visited < self.budget:
            self._enqueue_seeds()
            await self._bfs_loop(max_depth=_SHALLOW_BFS_MAX_DEPTH)

    # ── Hybrid strategy ────────────────────────────────────────────────────────

    async def _execute_hybrid(self) -> None:
        """Run both sitemap resolution and full BFS for coverage baseline/audit."""
        sitemap_url = self.source.get('sitemapUrl')
        sitemap_urls_set = await self._hybrid_resolve_and_crawl(sitemap_url)
        await self._hybrid_compute_and_update(sitemap_url, sitemap_urls_set)

    async def _hybrid_resolve_and_crawl(self, sitemap_url: str | None) -> set[str]:
        """Phases 1-2: resolve sitemap items and run full BFS. Return sitemap URL set."""
        sitemap_urls_set: set[str] = set()

        if sitemap_url:
            sitemap_items = await resolve_sitemap(sitemap_url, self._http)
            sitemap_urls_set = {item.url for item in sitemap_items}

            filtered = [
                item
                for item in sitemap_items
                if not self._is_outside_seed_scope(item.url)
                and not should_exclude(item.url, self.source)
            ]
            await self._process_frontier_list(filtered)

        if self.metrics.pages_visited < self.budget:
            self._enqueue_seeds()
            await self._bfs_loop()

        return sitemap_urls_set

    async def _hybrid_compute_and_update(
        self, sitemap_url: str | None, sitemap_urls_set: set[str]
    ) -> None:
        """Phases 3-5: compute coverage ratio, verify lastmod, update source."""
        from app.services.coverage import (
            compute_coverage_ratio,
            verify_lastmod_reliability,
        )

        ratio = compute_coverage_ratio(sitemap_urls_set, self.seen_urls.copy())

        # Spot-check lastmod reliability.
        sitemap_items_for_check = (
            await resolve_sitemap(sitemap_url, self._http) if sitemap_url else []
        )
        sample = (
            random.sample(
                sitemap_items_for_check,
                min(10, len(sitemap_items_for_check)),
            )
            if sitemap_items_for_check
            else []
        )
        lastmod_reliable = (
            await verify_lastmod_reliability(
                sample,
                self._http,
                self._lookup_registry,
            )
            if sample
            else None
        )

        # Update source with coverage data.
        source_update: dict = {'sitemapCoverageRatio': ratio}
        if lastmod_reliable is not None:
            source_update['sitemapLastmodReliable'] = lastmod_reliable
        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/sources/{self.source_id}',
                data=source_update,
            )
        except Exception:
            logger.warning('hybrid_source_update_failed', exc_info=True)

        logger.info(
            'hybrid_coverage_computed',
            source=self.source.get('name'),
            sitemap_url_count=len(sitemap_urls_set),
            bfs_url_count=len(self.seen_urls),
            coverage_ratio=round(ratio, 3),
            lastmod_reliable=lastmod_reliable,
        )

    # ── Hybrid-feed strategy ───────────────────────────────────────────────────

    async def _execute_hybrid_feed(self) -> None:
        """Run full feed collection and BFS to establish feed coverage baseline."""
        from app.services.coverage import compute_coverage_ratio

        feed_urls_set: set[str] = set()

        # Phase 1: Collect ALL feed items (no date filter) and process them.
        all_feed_items = await self._collect_feed_items(last_crawl_at=None)
        feed_urls_set = {item.url for item in all_feed_items}

        filtered = [
            item
            for item in all_feed_items
            if not self._is_outside_seed_scope(item.url)
            and not should_exclude(item.url, self.source)
        ]
        await self._process_frontier_list(filtered)

        # Phase 2: Run full BFS from seeds.
        if self.metrics.pages_visited < self.budget:
            self._enqueue_seeds()
            await self._bfs_loop()

        # Phase 3: Compute feed coverage ratio.
        ratio = compute_coverage_ratio(feed_urls_set, self.seen_urls)

        # Phase 4: Patch source with feed coverage ratio.
        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/sources/{self.source_id}',
                data={'feedCoverageRatio': ratio},
            )
        except Exception:
            logger.warning('hybrid_feed_source_update_failed', exc_info=True)

        logger.info(
            'hybrid_feed_coverage_computed',
            source=self.source.get('name'),
            feed_url_count=len(feed_urls_set),
            bfs_url_count=len(self.seen_urls),
            coverage_ratio=round(ratio, 3),
        )

    # ── BFS strategy ─────────────────────────────────────────────────────────

    async def _execute_bfs(self) -> None:
        """Run pure BFS from seed URLs."""
        self._enqueue_seeds()
        await self._bfs_loop()

    # ── Frontier item processing (sitemap/feed paths) ─────────────────────────

    async def _process_frontier_item(self, item: FrontierItem) -> None:
        """Process a single frontier item from sitemap or feed.

        Unlike BFS ``_process_url``, this does direct fetch without link-following
        for discovery.  Tags ``discoverySource`` on new registry entries.
        """
        url = item.url
        if url in self.seen_urls:
            return
        self.seen_urls.add(url)

        # Reject off-domain URLs.
        if self._is_off_domain(urlparse(url).hostname):
            self.metrics.pages_skipped += 1
            return

        entry = await self._lookup_registry(url)

        if entry is None:
            # New URL -- register and fetch directly as CONTENT.
            entry = await self._register_url(
                url=url,
                url_type='CONTENT',
                parent_id=None,
                anchor_text=item.anchor_text,
                depth=0,
                confidence=0.9,  # high confidence: sitemap/feed URLs are content
                discovery_source=item.discovery_source.value,
            )
            if entry is None:
                self.metrics.download_failures += 1
                return

            self.metrics.content_urls_discovered += 1
            await self._fetch_and_process_content(url, entry['id'])
            return

        # Existing URL -- check staleness.
        status = entry.get('status', 'ACTIVE')
        if status in ('DO_NOT_CRAWL', 'DEAD'):
            self.metrics.pages_skipped += 1
            return

        url_type = entry.get('urlType', 'UNKNOWN')
        if url_type == 'CONTENT':
            await self._handle_content(entry)
        else:
            # Sitemap/feed pointed to a NAVIGATION or UNKNOWN URL -- fetch anyway.
            await self._fetch_and_process_content(
                url,
                entry['id'],
                content_document_id=entry.get('contentDocumentId'),
            )

    async def _fetch_and_process_content(
        self,
        url: str,
        entry_id: str,
        *,
        content_document_id: str | None = None,
    ) -> None:
        """Fetch a URL and process it as content (S3 upload, registry update).

        Used by sitemap/feed paths.  Does NOT extract links for BFS discovery.
        """
        if self.metrics.pages_visited >= self.budget:
            return

        resp = await self._fetch_page(url, 'HTTP')
        if resp is None:
            self.metrics.download_failures += 1
            await self._track_failure(entry_id, 'fetch_failed')
            return

        self.metrics.pages_visited += 1

        if await self._check_http_error(entry_id, resp.status_code):
            return

        content_hash = hashlib.sha256(resp.content).hexdigest()
        update = self._build_registry_update_from_fetch(resp, content_hash)
        await self._update_registry(entry_id, update)

        await self._upload_content_to_s3(
            url,
            resp.content,
            entry_id,
            previous_document_id=content_document_id,
            response_content_type=resp.headers.get('content-type', ''),
        )

        content_type = resp.headers.get('content-type', '')

        logger.debug(
            'frontier_item_fetched',
            url=url,
            status_code=resp.status_code,
            content_bytes=len(resp.content),
            content_type=content_type.split(';')[0],
        )

    # ── BFS loop ──────────────────────────────────────────────────────────────

    def _enqueue_seeds(self) -> None:
        seed_urls = self.source.get('seedUrls', [])
        if not seed_urls:
            logger.warning('crawl_no_seeds', source=self.source.get('name'))

        for seed in seed_urls:
            full_url = f'https://{self.domain}{seed}' if seed.startswith('/') else seed
            self.queue.push(QueueItem(url=full_url, depth=0, priority=float('-inf')))
            self.seed_health[full_url] = {
                'url': full_url,
                'configuredAs': seed,
                'status': 'PENDING',
                'httpStatus': None,
            }

    async def _bfs_loop(self, *, max_depth: int | None = None) -> None:
        while self.queue and self.metrics.pages_visited < self.budget:
            item = self.queue.pop()

            if item.url in self.seen_urls:
                continue

            # Enforce depth limit for shallow BFS.
            if max_depth is not None and item.depth > max_depth:
                continue

            self.seen_urls.add(item.url)

            await self._process_url(item)

            # Rate-limit delay between requests.
            if self.crawl_delay > 0:
                self.metrics.rate_limit_delay_total_seconds += self.crawl_delay
                await asyncio.sleep(self.crawl_delay)

            # Periodic progress report.
            if (
                self.metrics.pages_visited > 0
                and self.metrics.pages_visited % _PROGRESS_INTERVAL == 0
            ):
                await self._report_progress()

    # ── Per-URL processing (BFS path) ───────────────────────────────────��─────

    async def _process_url(self, item: QueueItem) -> None:
        """Dispatch a URL to the right handler based on registry state."""
        # Reject off-domain URLs early.
        parsed = urlparse(item.url)
        if self._is_off_domain(parsed.hostname):
            logger.debug('url_skip_off_domain', url=item.url, domain=parsed.hostname)
            self.metrics.pages_skipped += 1
            return

        entry = await self._lookup_registry(item.url)

        if entry is None:
            logger.debug('url_new', url=item.url, depth=item.depth)
            await self._handle_new_url(item)
            return

        status = entry.get('status', 'ACTIVE')
        url_type = entry.get('urlType', 'UNKNOWN')

        if status in ('DO_NOT_CRAWL', 'DEAD'):
            logger.debug(
                'url_skip_status',
                url=item.url,
                status=status,
                url_type=url_type,
            )
            self.metrics.pages_skipped += 1
            self._record_seed_health(item.url, None, status)
            return

        logger.debug(
            'url_known',
            url=item.url,
            url_type=url_type,
            status=status,
            last_crawled=entry.get('lastCrawledAt'),
        )

        if url_type == 'NAVIGATION':
            await self._handle_navigation(entry, item)
        elif url_type == 'CONTENT':
            await self._handle_content(entry)
        elif url_type == 'UNKNOWN':
            await self._handle_unknown(entry, item)

    # ── New URL (BFS) ─────────────────────────────────────────────────────────

    async def _handle_new_url(self, item: QueueItem) -> None:
        """Classify a previously unseen URL, register it, and visit."""
        # Seed URLs are admin-configured starting points — always visit them
        # as NAVIGATION pages, bypassing the classifier entirely.
        is_seed = item.url in self.seed_health
        if is_seed:
            decision = ClassifyDecision(
                action=ClassifyAction.VISIT,
                url_type='NAVIGATION',
                confidence=1.0,
                reason='seed_url',
            )
            self.metrics.deterministic_classifier_hits += 1
        else:
            decision = classify_link(
                url=item.url,
                anchor_text=item.anchor_text,
                parent_url_type=item.parent_url_type,
                source_config=self.source,
            )

            if decision.action == ClassifyAction.ESCALATE:
                logger.info(
                    'url_escalate_to_llm',
                    url=item.url,
                    deterministic_score=round(decision.confidence, 3),
                )
                decision = await llm_classify(
                    url=item.url,
                    anchor_text=item.anchor_text,
                    parent_url=None,
                    source_domain=self.domain,
                    api_key=settings.ANTHROPIC_API_KEY,
                )
                self.metrics.llm_classifier_hits += 1
                self.metrics.llm_classifier_cost_usd += _LLM_COST_PER_CALL
            else:
                self.metrics.deterministic_classifier_hits += 1

        if decision.confidence < 0.4:
            self.metrics.low_confidence_classifications += 1

        if decision.action == ClassifyAction.SKIP:
            logger.debug(
                'url_new_skip',
                url=item.url,
                reason=decision.reason,
                confidence=round(decision.confidence, 3),
            )
            self.metrics.pages_skipped += 1
            return

        # Register in the Core API.
        entry = await self._register_url(
            url=item.url,
            url_type=decision.url_type,
            parent_id=item.parent_registry_id,
            anchor_text=item.anchor_text,
            depth=item.depth,
            confidence=decision.confidence,
            discovery_source=DiscoverySource.BFS.value,
        )
        if entry is None:
            self.metrics.download_failures += 1
            return

        logger.info(
            'url_registered',
            url=item.url,
            url_type=decision.url_type,
            confidence=round(decision.confidence, 3),
            reason=decision.reason,
            depth=item.depth,
            entry_id=entry['id'],
        )

        # Track discovery metrics.
        if decision.url_type == 'CONTENT':
            self.metrics.content_urls_discovered += 1
        elif decision.url_type == 'NAVIGATION':
            self.metrics.navigation_urls_discovered += 1

        await self._visit_page(
            item.url,
            entry['id'],
            decision.url_type,
            item.depth,
            render_mode='HTTP',
            is_new_url=True,
        )

    # ── NAVIGATION URL ────────────────────────────────────────────────────────

    async def _handle_navigation(self, entry: dict, item: QueueItem) -> None:
        """Revisit a NAVIGATION URL if its tier interval has expired."""
        last_crawled = entry.get('lastCrawledAt')
        interval = TIER_INTERVALS.get(self.crawl_tier)

        if last_crawled and interval:
            last_dt = parse_iso(last_crawled)
            if last_dt is None:
                last_dt = datetime.now(tz=UTC)  # unparseable -> treat as just crawled
            age = datetime.now(tz=UTC) - last_dt
            if age < interval:
                logger.debug(
                    'nav_skip_not_due',
                    url=item.url,
                    last_crawled=last_crawled,
                    tier=self.crawl_tier,
                    age_hours=round(age.total_seconds() / 3600, 1),
                )
                self.metrics.pages_skipped += 1
                return

        logger.debug('nav_revisit', url=item.url, last_crawled=last_crawled)
        await self._visit_page(
            item.url,
            entry['id'],
            'NAVIGATION',
            item.depth,
            render_mode=entry.get('renderMode', 'HTTP'),
        )

    # ── CONTENT URL ───────────────────────────────────────────────────────────

    async def _handle_content(self, entry: dict) -> None:
        """Check staleness via HEAD; re-download only if changed."""
        url = entry['url']
        entry_id = entry['id']

        try:
            resp = await self._http.head(url)
            self.metrics.http_fetches += 1
        except Exception:
            logger.warning('head_request_failed', url=url, exc_info=True)
            self.metrics.download_failures += 1
            await self._track_failure(entry_id, 'head_request_failed')
            return

        if await self._check_http_error(entry_id, resp.status_code):
            self.metrics.pages_skipped += 1
            return

        changed = self._detect_change(entry, resp)

        if changed:
            logger.info(
                'content_changed',
                url=url,
                old_etag=entry.get('etag'),
                new_etag=resp.headers.get('ETag'),
                old_last_modified=entry.get('lastModifiedHeader'),
                new_last_modified=resp.headers.get('Last-Modified'),
            )
            await self._redownload_content(
                url,
                entry_id,
                resp,
                render_mode=entry.get('renderMode', 'HTTP'),
                content_document_id=entry.get('contentDocumentId'),
            )
            self.metrics.content_urls_changed += 1
            self.change_detected = True
        else:
            logger.debug('content_unchanged', url=url)
            await self._update_registry(
                entry_id,
                {
                    'lastCrawledAt': now_utc_iso(),
                    'lastHttpStatus': resp.status_code,
                    'consecutiveFails': 0,
                },
            )
            self.metrics.content_urls_unchanged += 1

    # ── UNKNOWN URL ───────────────────────────────────────────────────────────

    async def _handle_unknown(self, entry: dict, item: QueueItem) -> None:
        """Re-classify an UNKNOWN URL, update the registry, and process."""
        logger.debug('url_reclassify', url=entry['url'], entry_id=entry['id'])

        decision = classify_link(
            url=entry['url'],
            anchor_text=item.anchor_text or entry.get('anchorText'),
            parent_url_type=item.parent_url_type,
            source_config=self.source,
        )

        if decision.action == ClassifyAction.ESCALATE:
            logger.info(
                'url_reclassify_escalate',
                url=entry['url'],
                deterministic_score=round(decision.confidence, 3),
            )
            decision = await llm_classify(
                url=entry['url'],
                anchor_text=item.anchor_text or entry.get('anchorText'),
                parent_url=None,
                source_domain=self.domain,
                api_key=settings.ANTHROPIC_API_KEY,
            )
            self.metrics.llm_classifier_hits += 1
            self.metrics.llm_classifier_cost_usd += _LLM_COST_PER_CALL
        else:
            self.metrics.deterministic_classifier_hits += 1

        if decision.action == ClassifyAction.SKIP:
            logger.debug(
                'url_reclassify_skip',
                url=entry['url'],
                reason=decision.reason,
            )
            self.metrics.pages_skipped += 1
            return

        # Persist the new type.
        if decision.url_type != 'UNKNOWN':
            logger.info(
                'url_reclassified',
                url=entry['url'],
                old_type='UNKNOWN',
                new_type=decision.url_type,
                confidence=round(decision.confidence, 3),
                reason=decision.reason,
            )
            await self._update_registry(
                entry['id'],
                {
                    'urlType': decision.url_type,
                    'classifierConfidence': decision.confidence,
                },
            )

        if decision.url_type == 'CONTENT':
            entry['urlType'] = 'CONTENT'
            await self._handle_content(entry)
        elif decision.url_type == 'NAVIGATION':
            entry['urlType'] = 'NAVIGATION'
            await self._handle_navigation(entry, item)
        else:
            # Still UNKNOWN -- visit once to gather information.
            await self._visit_page(
                entry['url'],
                entry['id'],
                'UNKNOWN',
                item.depth,
                render_mode=entry.get('renderMode', 'HTTP'),
                content_document_id=entry.get('contentDocumentId'),
            )

    # ── Page fetching & link extraction (BFS path) ────────────────────────────

    async def _visit_page(
        self,
        url: str,
        entry_id: str,
        url_type: str,
        depth: int,
        *,
        render_mode: str = 'HTTP',
        is_new_url: bool = False,
        content_document_id: str | None = None,
    ) -> None:
        """GET a page, update registry, and enqueue discovered links."""
        if self.metrics.pages_visited >= self.budget:
            return

        resp = await self._fetch_page(url, render_mode)
        if resp is None:
            self.metrics.download_failures += 1
            await self._track_failure(entry_id, 'fetch_failed')
            self._record_seed_health(url, None, 'FETCH_FAILED')
            return

        self.metrics.pages_visited += 1

        if await self._check_http_error(entry_id, resp.status_code):
            self._record_seed_health(url, resp.status_code, 'ERROR')
            return

        self._record_seed_health(url, resp.status_code, 'HEALTHY')

        # Shell detection for new URLs fetched via HTTP.
        content_type = resp.headers.get('content-type', '')
        if (
            is_new_url
            and resp.render_mode == 'HTTP'
            and 'text/html' in content_type
            and self._is_shell_html(resp.text)
        ):
            logger.info('shell_html_detected', url=url)
            headless_resp = await self._fetch_page(url, 'HEADLESS')
            if headless_resp is not None and headless_resp.status_code < 400:
                resp = headless_resp
                self.metrics.headless_fallbacks += 1
                await self._update_registry(entry_id, {'renderMode': 'HEADLESS'})
                logger.info('shell_html_headless_fallback', url=url)
            else:
                logger.warning('shell_html_headless_failed', url=url)

        # Re-read content_type after potential headless fallback swap.
        content_type = resp.headers.get('content-type', '')
        content_hash = hashlib.sha256(resp.content).hexdigest()

        update = self._build_registry_update_from_fetch(resp, content_hash)
        await self._update_registry(entry_id, update)

        if url_type == 'CONTENT':
            await self._upload_content_to_s3(
                url,
                resp.content,
                entry_id,
                previous_document_id=content_document_id,
                response_content_type=content_type,
            )

        # Extract and enqueue links from HTML responses.
        links: list[tuple[str, str | None]] = []
        enqueued = 0
        if 'text/html' in content_type:
            links = self._extract_links(resp.text, url)
            for link_url, anchor in links:
                if link_url in self.seen_urls:
                    continue
                if self._is_outside_seed_scope(link_url):
                    continue
                score = compute_deterministic_score(
                    link_url,
                    anchor,
                    url_type,
                    self.source,
                ).score
                self.queue.push(
                    QueueItem(
                        url=link_url,
                        anchor_text=anchor,
                        parent_registry_id=entry_id,
                        parent_url_type=url_type,
                        depth=depth + 1,
                        priority=compute_priority(score, DiscoverySource.BFS),
                    )
                )
                enqueued += 1

        log_fields: dict = {
            'url': url,
            'url_type': url_type,
            'status_code': resp.status_code,
            'render_mode': resp.render_mode,
            'content_bytes': len(resp.content),
        }
        if 'text/html' in content_type:
            log_fields.update(
                {
                    'links_found': len(links),
                    'links_enqueued': enqueued,
                    'queue_size': len(self.queue),
                    'depth': depth,
                }
            )
        else:
            log_fields['content_type'] = content_type.split(';')[0]

        logger.debug('page_visited', **log_fields)

    async def _redownload_content(
        self,
        url: str,
        entry_id: str,
        head_resp: httpx.Response,
        *,
        render_mode: str = 'HTTP',
        content_document_id: str | None = None,
    ) -> None:
        """Full GET for content that has changed since the last crawl."""
        if self.metrics.pages_visited >= self.budget:
            return

        resp = await self._fetch_page(url, render_mode)
        if resp is None:
            self.metrics.download_failures += 1
            return

        self.metrics.pages_visited += 1

        if await self._check_http_error(entry_id, resp.status_code):
            return

        content_hash = hashlib.sha256(resp.content).hexdigest()

        # Fall back to HEAD response headers for ETag/Last-Modified.
        fallback_headers: dict[str, str] = {}
        etag = head_resp.headers.get('ETag')
        if etag:
            fallback_headers['etag'] = etag
        last_mod = head_resp.headers.get('Last-Modified')
        if last_mod:
            fallback_headers['last-modified'] = last_mod

        update = self._build_registry_update_from_fetch(
            resp,
            content_hash,
            fallback_headers=fallback_headers,
        )
        await self._update_registry(entry_id, update)

        await self._upload_content_to_s3(
            url,
            resp.content,
            entry_id,
            previous_document_id=content_document_id,
            response_content_type=resp.headers.get('content-type', ''),
        )

    async def _upload_content_to_s3(
        self,
        url: str,
        content: bytes,
        entry_id: str,
        *,
        previous_document_id: str | None = None,
        response_content_type: str | None = None,
    ) -> str | None:
        """Request a presigned URL from the Core API and PUT the content to S3.

        When *previous_document_id* is provided the Core API will create a new
        version of the existing document (same ``versionGroupId``, incremented
        ``version``) instead of a brand-new document record.

        Returns the ``documentId`` on success, or ``None`` on failure.
        """
        # Derive filename from the URL path.
        path = urlparse(url).path
        filename = PurePosixPath(path).name or 'index.html'

        # Determine Content-Type from extension; fall back to the response
        # Content-Type header so extensionless HTML pages are not uploaded as
        # application/octet-stream blobs.
        suffix = PurePosixPath(filename).suffix.lower()
        content_type = _MIME_TYPES.get(suffix, '')
        if not content_type and response_content_type:
            # Use the media type from the HTTP response (strip parameters like charset).
            content_type = response_content_type.split(';')[0].strip()
        if not content_type:
            content_type = 'application/octet-stream'

        # Ensure the filename has an appropriate extension so downstream
        # consumers can identify the file type.
        if not suffix and content_type in _CONTENT_TYPE_EXTENSIONS:
            ext = _CONTENT_TYPE_EXTENSIONS[content_type]
            filename = f'{filename}{ext}'

        try:
            payload: dict = {'files': [filename]}
            if previous_document_id:
                payload['previousDocumentId'] = previous_document_id

            resp = await self.api.post(
                '/api/v1/documents/upload/service',
                data=payload,
            )
            upload_info = resp.get('data', {}).get('uploadUrls', [])
            if not upload_info:
                logger.warning('upload_service_no_urls', url=url, filename=filename)
                self.metrics.document_upload_failures += 1
                return None

            presigned_url: str = upload_info[0]['url']
            document_id: str = upload_info[0]['documentId']
        except Exception:
            logger.warning('upload_service_request_failed', url=url, exc_info=True)
            self.metrics.document_upload_failures += 1
            return None

        # PUT the raw bytes to S3.
        try:
            put_resp = await self._http.put(
                presigned_url,
                content=content,
                headers={'Content-Type': content_type},
            )
            put_resp.raise_for_status()
        except Exception:
            logger.warning(
                'upload_s3_put_failed',
                url=url,
                document_id=document_id,
                exc_info=True,
            )
            self.metrics.document_upload_failures += 1
            return None

        logger.info(
            'content_uploaded_to_s3',
            url=url,
            document_id=document_id,
            filename=filename,
            content_type=content_type,
            content_bytes=len(content),
        )
        self.metrics.documents_uploaded += 1

        # Link the document to the URL registry entry.
        await self._update_registry(
            entry_id,
            {
                'contentDocumentId': document_id,
            },
        )

        return document_id

    # ── Playwright lifecycle ────────────────────────────────────────────────

    async def _ensure_browser(self):
        """Lazily start Playwright and launch a headless Chromium browser."""
        if self._browser is not None and self._browser.is_connected():
            return

        if self._playwright is None:
            from playwright.async_api import async_playwright

            self._playwright = await async_playwright().start()

        self._browser = await self._playwright.chromium.launch(
            headless=True,
            args=['--no-sandbox', '--disable-dev-shm-usage'],
        )
        logger.info('playwright_browser_launched')

    async def _close_browser(self):
        """Shut down the Playwright browser and stop the Playwright process."""
        if self._browser is not None:
            try:
                await self._browser.close()
            except Exception:
                logger.warning('playwright_browser_close_failed', exc_info=True)
            self._browser = None

        if self._playwright is not None:
            try:
                await self._playwright.stop()
            except Exception:
                logger.warning('playwright_stop_failed', exc_info=True)
            self._playwright = None

    # ── Fetch abstraction layer ──────────────────────────────────────────────

    async def _fetch_page(
        self, url: str, render_mode: str = 'HTTP'
    ) -> FetchResponse | None:
        """Route a page fetch through HTTPX or Playwright based on render mode."""
        # Binary files always use HTTP regardless of render mode.
        suffix = PurePosixPath(urlparse(url).path).suffix.lower()
        if suffix in _BINARY_EXTENSIONS:
            render_mode = 'HTTP'

        if render_mode == 'HEADLESS':
            return await self._fetch_with_playwright(url)
        return await self._fetch_with_httpx(url)

    async def _fetch_with_httpx(self, url: str) -> FetchResponse | None:
        """Fetch a URL via HTTPX and return a unified FetchResponse."""
        try:
            resp = await self._http.get(url)
            self.metrics.http_fetches += 1
            return FetchResponse(
                status_code=resp.status_code,
                content=resp.content,
                text=resp.text,
                headers=dict(resp.headers),
                render_mode='HTTP',
            )
        except Exception:
            logger.warning('httpx_fetch_failed', url=url, exc_info=True)
            return None

    async def _fetch_with_playwright(self, url: str) -> FetchResponse | None:
        """Fetch a URL via Playwright headless browser and return a FetchResponse."""
        try:
            await self._ensure_browser()
            assert self._browser is not None
            page = await self._browser.new_page(
                user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
            )
            try:
                response = await page.goto(
                    url, wait_until='networkidle', timeout=30_000
                )

                status_code = response.status if response else 200
                content = await page.content()
                content_bytes = content.encode('utf-8')

                # Collect response headers from the main frame navigation.
                headers: dict[str, str] = {}
                if response:
                    headers = await response.all_headers()

                # Ensure text/html content type for rendered pages.
                if 'content-type' not in headers:
                    headers['content-type'] = 'text/html; charset=utf-8'

                self.metrics.http_fetches += 1
                self.metrics.headless_fetches += 1

                return FetchResponse(
                    status_code=status_code,
                    content=content_bytes,
                    text=content,
                    headers=headers,
                    render_mode='HEADLESS',
                )
            finally:
                await page.close()
        except Exception:
            logger.warning('playwright_fetch_failed', url=url, exc_info=True)
            return None

    def _build_registry_update_from_fetch(
        self,
        resp: FetchResponse,
        content_hash: str,
        *,
        fallback_headers: dict[str, str] | None = None,
    ) -> dict:
        """Build the registry update payload from a FetchResponse."""
        update: dict = {
            'lastCrawledAt': now_utc_iso(),
            'lastContentHash': content_hash,
            'contentLengthBytes': len(resp.content),
            'lastHttpStatus': resp.status_code,
            'consecutiveFails': 0,
        }

        fb = fallback_headers or {}

        etag = resp.headers.get('etag') or fb.get('etag')
        if etag:
            update['etag'] = etag

        last_mod = resp.headers.get('last-modified') or fb.get('last-modified')
        if last_mod:
            update['lastModifiedHeader'] = last_mod

        return update

    # ── Shell HTML detection ─────────────────────────────────────────────────

    @staticmethod
    def _is_shell_html(html: str) -> bool:
        """Detect if HTML is a JS-rendered app shell that needs headless rendering."""
        # Strip <script> and <style> blocks to get visible content.
        stripped = re.sub(r'<script[\s\S]*?</script>', '', html, flags=re.IGNORECASE)
        stripped = re.sub(r'<style[\s\S]*?</style>', '', stripped, flags=re.IGNORECASE)
        # Remove all remaining tags.
        visible_text = re.sub(r'<[^>]+>', ' ', stripped)
        visible_text = re.sub(r'\s+', ' ', visible_text).strip()
        visible_len = len(visible_text)

        # Strongest single signal: very little visible text.
        if visible_len < 150:
            return True

        signals = 0

        # <noscript> with meaningful content.
        noscript_match = re.search(
            r'<noscript[^>]*>([\s\S]*?)</noscript>',
            html,
            re.IGNORECASE,
        )
        if noscript_match:
            noscript_text = re.sub(r'<[^>]+>', '', noscript_match.group(1)).strip()
            if len(noscript_text) > 10:
                signals += 1

        # Empty framework root container.
        framework_ids = ('root', 'app', '__next', '__nuxt', '__app')
        for fid in framework_ids:
            pattern = (
                rf'<div[^>]*\bid=["\']?{re.escape(fid)}["\']?[^>]*>([\s\S]*?)</div>'
            )
            match = re.search(pattern, html, re.IGNORECASE)
            if match:
                inner_text = re.sub(r'<[^>]+>', '', match.group(1)).strip()
                if len(inner_text) < 50:
                    signals += 1
                    break

        # High script-to-content ratio.
        script_matches = re.findall(
            r'<script[\s\S]*?</script>',
            html,
            re.IGNORECASE,
        )
        script_len = sum(len(s) for s in script_matches)
        if script_len > 10 * visible_len and visible_len < 500:
            signals += 1

        # Framework markers in HTML.
        framework_markers = (
            '__NEXT_DATA__',
            'window.__NUXT__',
            'ng-app',
            'data-reactroot',
        )
        for marker in framework_markers:
            if marker in html:
                signals += 1
                break

        return signals >= 2

    @staticmethod
    def _detect_change(entry: dict, head_resp: httpx.Response) -> bool:
        """Compare HEAD response headers against stored values."""
        new_etag = head_resp.headers.get('ETag')
        old_etag = entry.get('etag')
        if new_etag and old_etag:
            return new_etag != old_etag

        new_lm = head_resp.headers.get('Last-Modified')
        old_lm = entry.get('lastModifiedHeader')
        if new_lm and old_lm:
            return new_lm != old_lm

        new_cl = head_resp.headers.get('Content-Length')
        old_cl = entry.get('contentLengthBytes')
        if new_cl and old_cl:
            return int(new_cl) != old_cl

        # No headers to compare -- assume changed (conservative).
        return True

    @staticmethod
    def _normalize_domain(domain: str) -> str:
        """Strip leading 'www.' for domain comparisons."""
        return domain.removeprefix('www.')

    def _is_off_domain(self, hostname: str | None) -> bool:
        """Return True if *hostname* does not match the source's configured domain."""
        if hostname is None:
            return False
        return self._normalize_domain(hostname) != self._normalize_domain(self.domain)

    def _is_outside_seed_scope(self, url: str) -> bool:
        """Return True if the URL's path is not under any seed path prefix.

        When no seed path prefixes are configured (e.g. seeds are at domain
        root), all on-domain URLs are in scope and this returns False.
        """
        if not self._seed_path_prefixes:
            return False  # no restriction
        url_path = urlparse(url).path.rstrip('/')
        return not any(
            url_path == prefix or url_path.startswith(prefix + '/')
            for prefix in self._seed_path_prefixes
        )

    def _extract_links(self, html: str, base_url: str) -> list[tuple[str, str | None]]:
        """Parse <a href> tags and return (absolute_url, anchor_text) pairs."""
        links: list[tuple[str, str | None]] = []
        try:
            soup = BeautifulSoup(html, 'lxml')
        except Exception:
            try:
                soup = BeautifulSoup(html, 'html.parser')
            except Exception:
                return links

        for tag in soup.find_all('a', href=True):
            href: str = tag['href']
            anchor = tag.get_text(strip=True) or None

            full_url = urljoin(base_url, href)
            parsed = urlparse(full_url)

            # Strip fragment.
            clean_url = parsed._replace(fragment='').geturl()

            # Only follow same-domain links.
            if self._is_off_domain(parsed.hostname):
                continue

            links.append((clean_url, anchor))

        return links

    # ── Sitemap discovery ─────────────────────────────────────────────────────

    async def _maybe_discover_sitemap(self) -> None:
        """Attempt automatic sitemap discovery if not configured.

        Updates the source via the Core API on success or failure.
        Re-attempts monthly for sources marked ``sitemapNotAvailable``.
        """
        if self.source.get('sitemapUrl'):
            return  # already configured

        if self.source.get('sitemapNotAvailable'):
            set_at = self.source.get('sitemapNotAvailableSetAt')
            if not set_at:
                return  # explicitly marked unavailable (e.g. seed config), skip
            set_dt = parse_iso(set_at)
            if (
                set_dt
                and (datetime.now(tz=UTC) - set_dt).days < _SITEMAP_REDISCOVERY_DAYS
            ):
                return  # checked recently, skip

        discovered_url = await discover_sitemap(self.domain, self._http)

        if discovered_url:
            await self.api.patch(
                f'/api/v1/internal/crawler/sources/{self.source_id}',
                data={
                    'sitemapUrl': discovered_url,
                    'sitemapNotAvailable': False,
                },
            )
            self.source['sitemapUrl'] = discovered_url
            logger.info(
                'sitemap_auto_discovered', domain=self.domain, url=discovered_url
            )
        else:
            await self.api.patch(
                f'/api/v1/internal/crawler/sources/{self.source_id}',
                data={
                    'sitemapNotAvailable': True,
                    'sitemapNotAvailableSetAt': now_utc_iso(),
                },
            )
            logger.info('sitemap_discovery_failed', domain=self.domain)

    # ── Helpers ───────────────────────────────────────────────────────────────

    def _parse_last_crawl_at(self) -> datetime | None:
        """Parse the source's ``lastCrawlCycleAt`` into a datetime."""
        raw = self.source.get('lastCrawlCycleAt')
        if raw is None:
            return None
        return parse_iso(raw)

    def _record_seed_health(
        self, url: str, http_status: int | None, status: str
    ) -> None:
        """Update the health record for a seed URL if it was enqueued as a seed."""
        if url not in self.seed_health:
            return
        self.seed_health[url]['httpStatus'] = http_status
        self.seed_health[url]['status'] = status

    # ── Core API helpers ──────────────────────────────────────────────────────

    async def _lookup_registry(self, url: str) -> dict | None:
        """Return the registry entry for *url*, or ``None`` if not found."""
        return await self.api.get_or_none(
            '/api/v1/internal/crawler/url-registry/lookup',
            params={'url': url},
        )

    async def _register_url(
        self,
        url: str,
        url_type: str,
        parent_id: str | None,
        anchor_text: str | None,
        depth: int,
        confidence: float,
        discovery_source: str = 'BFS',
    ) -> dict | None:
        try:
            resp = await self.api.post(
                '/api/v1/internal/crawler/url-registry',
                data={
                    'url': url,
                    'sourceId': self.source_id,
                    'urlType': url_type,
                    'renderMode': self.source.get('defaultRenderMode', 'HTTP'),
                    'discoveredFromId': parent_id,
                    'anchorText': anchor_text,
                    'discoveryDepth': depth,
                    'discoveredInCycleId': self.cycle_id,
                    'classifierConfidence': confidence,
                    'discoverySource': discovery_source,
                },
            )
            return resp.get('data')
        except Exception:
            logger.warning('register_url_failed', url=url, exc_info=True)
            return None

    async def _update_registry(self, entry_id: str, data: dict) -> None:
        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/url-registry/{entry_id}',
                data=data,
            )
        except Exception:
            logger.warning('update_registry_failed', entry_id=entry_id, exc_info=True)

    async def _check_http_error(self, entry_id: str, status_code: int) -> bool:
        """If *status_code* indicates an HTTP error, track the failure and return True."""
        if status_code >= 400:
            await self._track_failure(entry_id, f'http_{status_code}', status_code)
            return True
        return False

    async def _track_failure(
        self, entry_id: str, reason: str, http_status: int | None = None
    ) -> None:
        """Increment consecutive failure count; mark DEAD after threshold."""
        try:
            resp = await self.api.get(
                f'/api/v1/internal/crawler/url-registry/{entry_id}',
            )
            entry = resp.get('data', {})
            fails = entry.get('consecutiveFails', 0) + 1

            update: dict = {
                'consecutiveFails': fails,
                'lastFailReason': reason,
            }
            if http_status is not None:
                update['lastHttpStatus'] = http_status

            if fails >= _MAX_CONSECUTIVE_FAILS:
                update.update(
                    {
                        'status': 'DEAD',
                        'statusReason': f'{fails} consecutive failures: {reason}',
                        'statusSetAt': now_utc_iso(),
                        'statusSetBy': 'system',
                    }
                )
                logger.warning(
                    'url_marked_dead',
                    url=entry.get('url'),
                    entry_id=entry_id,
                    consecutive_fails=fails,
                    reason=reason,
                )
            else:
                logger.debug(
                    'url_failure_tracked',
                    url=entry.get('url'),
                    entry_id=entry_id,
                    consecutive_fails=fails,
                    reason=reason,
                    http_status=http_status,
                )

            await self._update_registry(entry_id, update)
        except Exception:
            logger.warning('track_failure_failed', entry_id=entry_id, exc_info=True)

    # ── Cycle reporting ───────────────────────────────────────────────────────

    def _metrics_payload(self) -> dict:
        m = self.metrics
        return {
            'pagesVisited': m.pages_visited,
            'pagesSkipped': m.pages_skipped,
            'navigationUrlsDiscovered': m.navigation_urls_discovered,
            'contentUrlsDiscovered': m.content_urls_discovered,
            'contentUrlsChanged': m.content_urls_changed,
            'contentUrlsUnchanged': m.content_urls_unchanged,
            'deterministicClassifierHits': m.deterministic_classifier_hits,
            'llmClassifierHits': m.llm_classifier_hits,
            'llmClassifierCostUsd': m.llm_classifier_cost_usd,
            'httpFetches': m.http_fetches,
            'downloadFailures': m.download_failures,
            'lowConfidenceClassifications': m.low_confidence_classifications,
            'rateLimitDelayTotalSeconds': m.rate_limit_delay_total_seconds,
            'documentsUploaded': m.documents_uploaded,
            'documentUploadFailures': m.document_upload_failures,
            'headlessFetches': m.headless_fetches,
            'headlessFallbacks': m.headless_fallbacks,
        }

    async def _report_progress(self) -> None:
        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/cycles/{self.cycle_id}',
                data=self._metrics_payload(),
            )
        except Exception:
            logger.warning(
                'progress_report_failed', cycle_id=self.cycle_id, exc_info=True
            )

    async def _complete_cycle(self) -> None:
        """Mark the cycle as COMPLETED and update the source."""
        now = datetime.now(tz=UTC)
        duration_ms = int((now - self.started_at).total_seconds() * 1000)

        m = self.metrics
        logger.info(
            'crawl_cycle_summary',
            cycle_id=self.cycle_id,
            source=self.source.get('name'),
            strategy=self.strategy,
            duration_seconds=round(duration_ms / 1000, 1),
            pages_visited=m.pages_visited,
            pages_skipped=m.pages_skipped,
            budget=self.budget,
            budget_exhausted=m.pages_visited >= self.budget,
            content_discovered=m.content_urls_discovered,
            content_changed=m.content_urls_changed,
            content_unchanged=m.content_urls_unchanged,
            nav_discovered=m.navigation_urls_discovered,
            classifier_deterministic=m.deterministic_classifier_hits,
            classifier_llm=m.llm_classifier_hits,
            classifier_llm_cost_usd=round(m.llm_classifier_cost_usd, 4),
            low_confidence=m.low_confidence_classifications,
            download_failures=m.download_failures,
            change_detected=self.change_detected,
        )

        payload = self._metrics_payload()
        payload.update(
            {
                'status': 'COMPLETED',
                'endedAt': now.isoformat(),
                'durationMs': duration_ms,
                'budgetExhausted': self.metrics.pages_visited >= self.budget,
                'crawlStrategy': self.strategy,
            }
        )

        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/cycles/{self.cycle_id}',
                data=payload,
            )
        except Exception:
            logger.exception('complete_cycle_failed', cycle_id=self.cycle_id)

        # Update the CrawlSource.
        source_update: dict = {'lastCrawlCycleAt': now.isoformat()}
        if self.change_detected:
            source_update['cyclesWithoutChange'] = 0
            source_update['lastChangeDetectedAt'] = now.isoformat()
        else:
            source_update['cyclesWithoutChange'] = (
                self.source.get('cyclesWithoutChange', 0) + 1
            )

        if self.seed_health:
            source_update['seedHealthReport'] = {
                'checkedAt': now.isoformat(),
                'seeds': list(self.seed_health.values()),
            }

        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/sources/{self.source_id}',
                data=source_update,
            )
        except Exception:
            logger.exception('update_source_failed', source_id=self.source_id)

    async def _fail_cycle(self) -> None:
        now = datetime.now(tz=UTC)
        duration_ms = int((now - self.started_at).total_seconds() * 1000)
        try:
            await self.api.patch(
                f'/api/v1/internal/crawler/cycles/{self.cycle_id}',
                data={
                    'status': 'FAILED',
                    'endedAt': now.isoformat(),
                    'durationMs': duration_ms,
                    'failureReason': 'crawl_worker_exception',
                    'crawlStrategy': self.strategy,
                    **self._metrics_payload(),
                },
            )
        except Exception:
            logger.exception('fail_cycle_failed', cycle_id=self.cycle_id)

    def _summary(self) -> dict:
        m = self.metrics
        return {
            'cycle_id': self.cycle_id,
            'source_id': self.source_id,
            'status': 'completed',
            'strategy': self.strategy,
            'pages_visited': m.pages_visited,
            'pages_skipped': m.pages_skipped,
            'content_urls_discovered': m.content_urls_discovered,
            'content_urls_changed': m.content_urls_changed,
            'navigation_urls_discovered': m.navigation_urls_discovered,
            'llm_classifier_hits': m.llm_classifier_hits,
            'deterministic_classifier_hits': m.deterministic_classifier_hits,
            'budget_exhausted': m.pages_visited >= self.budget,
        }
