"""Configurable query deduplication abstraction.

Provides a unified API for detecting near-duplicate queries.  The
underlying mechanism is Jaccard similarity (token overlap), with
thresholds configurable via dedup mode:

- ``aggressive``: Jaccard threshold 0.6 — blocks more aggressively.
- ``moderate`` (default): Jaccard threshold 0.7 — current behaviour.
- ``off``: Dedup disabled entirely.

A future upgrade can swap the Jaccard internals for cosine similarity
using an embedding API without changing the public interface.
"""

from __future__ import annotations

from typing import Any

_MODE_THRESHOLDS: dict[str, float] = {
    'aggressive': 0.6,
    'moderate': 0.7,
    'off': 0.0,
}


def find_similar(
    query_tokens: set[str],
    seen_cache: dict[frozenset[str], Any],
    *,
    mode: str = 'moderate',
) -> Any | None:
    """Find a previously-seen query with similarity above the mode threshold.

    Parameters
    ----------
    query_tokens:
        Set of lowercase tokens for the current query.
    seen_cache:
        Mapping from frozen token sets to cached results.
    mode:
        Dedup mode — ``aggressive``, ``moderate``, or ``off``.

    Returns
    -------
    The cached result if a similar query exists, otherwise ``None``.
    Returns ``None`` immediately when mode is ``off``.
    """
    if mode == 'off':
        return None

    threshold = _MODE_THRESHOLDS.get(mode, 0.7)

    for cached_tokens, cached_result in seen_cache.items():
        intersection = len(query_tokens & cached_tokens)
        union = len(query_tokens | cached_tokens)
        if union > 0 and intersection / union >= threshold:
            return cached_result

    return None
