"""Persistent file-based lookup cache for skill routing results."""

from __future__ import annotations

import hashlib
import json
import logging
import os
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_ROUTING_CACHE_MAX_ENTRIES = 500
_ROUTING_CACHE_DIR: Path | None = None


def _cache_dir() -> Path:
    """Return (and lazily create) the persistent lookup cache directory."""
    global _ROUTING_CACHE_DIR  # noqa: PLW0603
    if _ROUTING_CACHE_DIR is None:
        base = os.environ.get(
            'SKILL_CACHE_DIR', str(Path.home() / '.wavv' / 'skill_cache')
        )
        _ROUTING_CACHE_DIR = Path(base)
        _ROUTING_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return _ROUTING_CACHE_DIR


def _cache_key(catalog: str, context: str) -> str:
    """SHA-256 hex digest of catalog + context."""
    return hashlib.sha256((catalog + context).encode()).hexdigest()


def _cache_get(key: str) -> list[dict[str, Any]] | None:
    """Read cached lookup result. Returns None on miss or error."""
    path = _cache_dir() / f'{key}.json'
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if isinstance(data, list):
            logger.debug('Skill lookup cache hit: %s', key[:12])
            return data
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        pass
    return None


def _cache_put(key: str, result: list[dict[str, Any]]) -> None:
    """Write lookup result to cache. Prunes oldest entries if over limit."""
    cache = _cache_dir()
    path = cache / f'{key}.json'
    try:
        path.write_text(json.dumps(result), encoding='utf-8')
    except OSError:
        logger.debug('Failed to write skill lookup cache entry', exc_info=True)
        return

    try:
        entries = sorted(cache.glob('*.json'), key=lambda p: p.stat().st_mtime)
        excess = len(entries) - _ROUTING_CACHE_MAX_ENTRIES
        if excess > 0:
            for old in entries[:excess]:
                old.unlink(missing_ok=True)
    except OSError:
        pass
