"""Shared frontier data types and utilities used by all crawl strategies."""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum


class DiscoverySource(StrEnum):
    """How a URL was first discovered."""

    SITEMAP = 'SITEMAP'
    FEED = 'FEED'
    BFS = 'BFS'
    MANUAL = 'MANUAL'


@dataclass
class FrontierItem:
    """A URL discovered by sitemap, feed, or BFS that should be fetched."""

    url: str
    discovery_source: DiscoverySource
    lastmod: datetime | None = None
    anchor_text: str | None = None


DISCOVERY_SOURCE_WEIGHT: dict[DiscoverySource, float] = {
    DiscoverySource.SITEMAP: 0.0,
    DiscoverySource.FEED: 0.5,
    DiscoverySource.BFS: 1.0,
    DiscoverySource.MANUAL: 1.5,
}
"""Numeric weights for priority queue ordering (lower = higher urgency)."""


def compute_priority(classifier_score: float, source: DiscoverySource) -> float:
    """Combine classifier score and discovery source into a queue priority.

    Lower return value → processed first.  A high-confidence content URL
    from a sitemap gets the best (lowest) priority; a generic BFS link
    with a low score gets a higher (worse) value.
    """
    return -classifier_score + DISCOVERY_SOURCE_WEIGHT[source]


def deduplicate_frontier(items: list[FrontierItem]) -> list[FrontierItem]:
    """Remove duplicate URLs, preferring sitemap > feed > BFS > manual."""
    priority = {
        DiscoverySource.SITEMAP: 0,
        DiscoverySource.FEED: 1,
        DiscoverySource.BFS: 2,
        DiscoverySource.MANUAL: 3,
    }
    seen: dict[str, FrontierItem] = {}
    for item in items:
        existing = seen.get(item.url)
        if (
            existing is None
            or priority[item.discovery_source] < priority[existing.discovery_source]
        ):
            seen[item.url] = item
    return list(seen.values())
