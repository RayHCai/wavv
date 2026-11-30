"""
Lightweight URL exclusion filter for sitemap/feed-discovered URLs.

Unlike the full classifier (classifier.py), this only rejects obviously
irrelevant utility URLs.  No scoring, no LLM fallback.  Sitemap and feed
URLs are overwhelmingly content pages by definition; heavy classification
is reserved for BFS-discovered URLs.

Reuses the skip patterns defined in ``classifier.py`` to avoid duplication.
"""

from app.services.classifier import _SKIP_PATTERNS, _matches_denied_paths


def should_exclude(url: str, source_config: dict | None = None) -> bool:
    """Return True if the URL should be excluded from the crawl frontier.

    Checks the shared skip patterns from the classifier and the source's
    ``deniedPathPatterns``.
    """
    for pattern in _SKIP_PATTERNS:
        if pattern.search(url):
            return True

    return bool(source_config and _matches_denied_paths(url, source_config))
