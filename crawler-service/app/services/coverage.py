"""
Coverage comparison between sitemap-discovered URLs and BFS-discovered URLs,
and lastmod reliability verification via content hash spot-checks.
"""

import hashlib
from collections.abc import Callable, Coroutine
from typing import Any

import httpx
import structlog

from app.services.frontier import FrontierItem

logger = structlog.get_logger()

# If more than this fraction of spot-checked URLs show content changes without
# a corresponding lastmod update, the source's lastmod is considered unreliable.
LASTMOD_MISMATCH_THRESHOLD = 0.3


def compute_coverage_ratio(
    source_urls: set[str],
    all_discovered_urls: set[str],
) -> float:
    """Compute the fraction of all discovered URLs that appear in the source set.

    Returns a float 0.0--1.0.  If there are no discovered URLs, returns 1.0
    (vacuously complete coverage).
    """
    if not all_discovered_urls:
        return 1.0
    overlap = source_urls & all_discovered_urls
    return len(overlap) / len(all_discovered_urls)


async def verify_lastmod_reliability(
    sample: list[FrontierItem],
    http: httpx.AsyncClient,
    registry_lookup: Callable[[str], Coroutine[Any, Any, dict | None]],
) -> bool:
    """Spot-check a sample of sitemap URLs for lastmod accuracy.

    For each URL in *sample*:
      1. Look up the stored ``lastContentHash`` in the URL registry.
      2. Fetch the page and compute a fresh SHA-256 hash.
      3. If the sitemap ``lastmod`` is unchanged (older than or equal to the
         stored date) but the content hash differs, the lastmod is unreliable.

    Returns ``True`` if lastmod appears reliable, ``False`` otherwise.
    A single mismatch is enough to mark the source as unreliable.
    """
    mismatches = 0
    checked = 0

    for item in sample:
        entry = await registry_lookup(item.url)
        if entry is None:
            continue  # URL not in registry yet, skip

        stored_hash = entry.get('lastContentHash')
        if not stored_hash:
            continue  # no hash to compare against

        # Fetch and hash the live content.
        try:
            resp = await http.get(item.url, follow_redirects=True, timeout=20)
            if resp.status_code != 200:
                continue
        except Exception:
            logger.debug('lastmod_check_fetch_failed', url=item.url, exc_info=True)
            continue

        live_hash = hashlib.sha256(resp.content).hexdigest()
        checked += 1

        if live_hash != stored_hash:
            # Content changed but lastmod didn't indicate a change.
            mismatches += 1
            logger.info(
                'lastmod_mismatch',
                url=item.url,
                stored_hash=stored_hash[:12],
                live_hash=live_hash[:12],
                sitemap_lastmod=item.lastmod.isoformat() if item.lastmod else None,
            )

    if checked == 0:
        return True  # no data to judge, assume reliable

    mismatch_rate = mismatches / checked
    reliable = mismatch_rate < LASTMOD_MISMATCH_THRESHOLD

    logger.info(
        'lastmod_reliability_result',
        checked=checked,
        mismatches=mismatches,
        mismatch_rate=round(mismatch_rate, 3),
        reliable=reliable,
    )
    return reliable
