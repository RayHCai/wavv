"""Hierarchical skill discovery and loading.

Skills are markdown files organized in a folder hierarchy::

    skills/
    ├── _base.md              # Shared base instructions (always loaded)
    ├── excel/
    │   └── excel.md
    ├── research/
    │   ├── _overview.md
    │   ├── retrieval.md
    │   └── extraction.md
    └── synthesis/
        ├── _overview.md
        └── notice_response.md

Loading model (the simple one):
    1. ``_base.md`` is ALWAYS loaded.
    2. A *catalog summary* is built listing every skill by name plus the
       first 250 characters of its markdown body.  This is injected into
       the system prompt so the agent can discover what's available.
    3. Full skill content is fetched on demand via :func:`lookup_skill`
       (exposed to the agent as the ``lookup_skill`` tool).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
from pathlib import Path
from typing import TYPE_CHECKING, Any

from app.core.constants import ModelName
from app.services.agent.llm_utils import (
    extract_tool_call,
    system_with_cache,
    traced_llm_call,
)
from app.services.agent.prompt_loader import load_prompt

if TYPE_CHECKING:
    from app.services.agent.observability import AgentTracer

logger = logging.getLogger(__name__)

_SKILLS_DIR = Path(__file__).parent

_DEFAULT_SKILL_ROUTER_MODEL = ModelName.HAIKU
_PREVIEW_CHARS = 250
_ROUTING_CACHE_MAX_ENTRIES = 500

# ---------------------------------------------------------------------------
# Persistent lookup cache (file-based, content-addressed)
# ---------------------------------------------------------------------------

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


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _read_md(path: Path) -> str:
    """Read a markdown skill file.  Returns empty string if missing."""
    try:
        return path.read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        logger.warning('Skill file not found: %s', path)
        return ''


def _preview(text: str, limit: int = _PREVIEW_CHARS) -> str:
    """Return the first *limit* characters of *text*, single-lined."""
    flat = ' '.join(text.split())
    if len(flat) <= limit:
        return flat
    return flat[: limit - 3].rstrip() + '...'


def _iter_skill_files() -> list[tuple[str, Path]]:
    """Yield ``(qualified_name, path)`` for every loadable skill file.

    Skips ``system/`` (infrastructure prompts), ``_base.md`` (loaded
    separately), and any other top-level dotfiles.
    """
    items: list[tuple[str, Path]] = []
    for folder_path in sorted(_SKILLS_DIR.iterdir()):
        if not folder_path.is_dir() or folder_path.name.startswith('_'):
            continue
        if folder_path.name == 'system':
            continue
        for md_file in sorted(folder_path.glob('*.md')):
            if md_file.name.startswith('_'):
                # Folder overviews — surfaced via the `_overview` qualified name
                qualified = f'{folder_path.name}/_overview'
            else:
                qualified = f'{folder_path.name}/{md_file.stem}'
            items.append((qualified, md_file))
    return items


# ---------------------------------------------------------------------------
# Catalog summary (the only thing injected into the system prompt)
# ---------------------------------------------------------------------------

_cached_catalog_summary: str | None = None
_cached_full_catalog: str | None = None


def build_skill_catalog_summary() -> str:
    """Return a compact catalog of every skill: name + 250-char preview.

    This is intended for direct injection into the agent's system prompt.
    The agent can call the ``lookup_skill`` tool to fetch the full body
    of any skill it wants to use.
    """
    global _cached_catalog_summary  # noqa: PLW0603
    if _cached_catalog_summary is not None:
        return _cached_catalog_summary

    lines: list[str] = ['## Available skills (preview)\n']
    lines.append(
        'Each entry below shows a skill name and the first ~250 characters '
        'of its content. Use the `lookup_skill` tool to fetch the full body '
        'of any skill that looks relevant to the task.\n'
    )

    for qualified, path in _iter_skill_files():
        body = _read_md(path)
        if not body:
            continue
        lines.append(f'- **{qualified}** — {_preview(body)}')

    _cached_catalog_summary = '\n'.join(lines)
    return _cached_catalog_summary


def _build_full_catalog() -> str:
    """Build a richer catalog used by :func:`lookup_skill` for routing.

    Includes folder overviews so the LLM router has enough context to pick
    the right skill files.  Cached after first call.
    """
    global _cached_full_catalog  # noqa: PLW0603
    if _cached_full_catalog is not None:
        return _cached_full_catalog

    catalog_parts: list[str] = []
    for folder_path in sorted(_SKILLS_DIR.iterdir()):
        if not folder_path.is_dir() or folder_path.name.startswith('_'):
            continue
        if folder_path.name == 'system':
            continue

        folder_name = folder_path.name
        overview_text = _read_md(folder_path / '_overview.md')

        sub_skills: list[str] = []
        for md_file in sorted(folder_path.glob('*.md')):
            if md_file.name.startswith('_'):
                continue
            sub_skills.append(md_file.stem)

        entry = f'## {folder_name}\n{overview_text}'
        if sub_skills:
            entry += f'\nSub-skills: {", ".join(sub_skills)}'
        catalog_parts.append(entry)

    _cached_full_catalog = '\n\n'.join(catalog_parts)
    return _cached_full_catalog


# ---------------------------------------------------------------------------
# LLM-based skill selection (used only by lookup_skill)
# ---------------------------------------------------------------------------

_SELECT_SKILLS_TOOL: dict = {
    'name': 'select_skills',
    'description': (
        'Evaluate ALL skill folders against this query. For each folder, '
        'provide a relevance score from 0.0 to 1.0. Only include folders '
        'with score > 0.0. Rank by score descending.'
    ),
    'input_schema': {
        'type': 'object',
        'properties': {
            'selected_folders': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'properties': {
                        'folder': {
                            'type': 'string',
                            'description': 'Folder name (e.g. "excel", "research", "synthesis")',
                        },
                        'confidence': {
                            'type': 'number',
                            'description': (
                                'Relevance score 0.0-1.0. '
                                '1.0 = certainly needed, 0.5 = possibly needed, '
                                '0.0 = not relevant.'
                            ),
                        },
                        'skills': {
                            'type': 'array',
                            'items': {'type': 'string'},
                            'description': (
                                'Sub-skill names to load from this folder. '
                                'Use ["ALL"] to load every sub-skill in the folder.'
                            ),
                        },
                    },
                    'required': ['folder', 'confidence', 'skills'],
                },
            },
        },
        'required': ['selected_folders'],
    },
}

_ROUTER_SYSTEM = load_prompt('skill_router')


def _select_skills_via_llm(
    context_text: str,
    catalog: str,
    *,
    router_model: str | None = None,
    tracer: AgentTracer | None = None,
    parent_span: Any | None = None,
) -> list[dict[str, Any]]:
    """Call Haiku to select relevant skills from the catalog.

    Returns a list of ``{"folder": str, "confidence": float, "skills": list[str]}``
    dicts ranked by confidence descending.  On failure, returns an empty list.
    """
    model = router_model or _DEFAULT_SKILL_ROUTER_MODEL

    user_message = f'# Query\n{context_text}\n\n# Available skills\n{catalog}'

    response = traced_llm_call(
        model=model,
        max_tokens=512,
        messages=[{'role': 'user', 'content': user_message}],
        system=system_with_cache(_ROUTER_SYSTEM),
        tools=[_SELECT_SKILLS_TOOL],
        tool_choice={'type': 'any'},
        tracer=tracer,
        trace_name='skill-lookup',
        parent_span=parent_span,
    )

    tool_input = extract_tool_call(response, 'select_skills')
    if tool_input is not None:
        return tool_input.get('selected_folders', [])

    return []


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def load_base() -> str:
    """Load the base instructions that apply to every agent."""
    return _read_md(_SKILLS_DIR / '_base.md')


def load_folder(
    folder: str,
    *,
    all_skills: bool = False,
    selected_skills: list[str] | None = None,
) -> str:
    """Load skills from a folder.

    Parameters
    ----------
    folder:
        Folder name (e.g. ``"excel"``, ``"research"``).
    all_skills:
        If True, load every ``.md`` file in the folder.
    selected_skills:
        Explicit list of sub-skill names to load. When set, only these
        ``.md`` files are loaded. Ignored if *all_skills* is True.

    Returns
    -------
    Concatenated markdown content.
    """
    folder_path = _SKILLS_DIR / folder
    if not folder_path.is_dir():
        logger.warning('Skill folder not found: %s', folder_path)
        return ''

    parts: list[str] = []

    overview_content = _read_md(folder_path / '_overview.md')
    if overview_content:
        parts.append(overview_content)

    for md_file in sorted(folder_path.glob('*.md')):
        if md_file.name.startswith('_'):
            continue

        if all_skills or (
            selected_skills is not None and md_file.stem in selected_skills
        ):
            content = _read_md(md_file)
            if content:
                parts.append(content)

    return '\n\n---\n\n'.join(parts)


def discover_and_load() -> str:
    """Compose the base instructions plus the full skill catalog summary.

    Returns the markdown blob to inject into the agent system prompt.
    No routing, no scoping, no per-task filtering — every skill name and
    its 250-char preview ends up in the prompt.
    """
    sections: list[str] = []

    base_content = load_base()
    if base_content:
        sections.append(base_content)

    sections.append(build_skill_catalog_summary())

    composed = '\n\n---\n\n'.join(sections)
    logger.info(
        'Composed skill instructions: %d sections, %d chars',
        len(sections),
        len(composed),
    )
    return composed


def lookup_skill(query: str) -> str:
    """Find and return skill content matching a free-text query.

    Uses Haiku to match the query against the full skill catalog, then
    loads and returns the matched skill documents.  Called by the
    ``lookup_skill`` tool during execution so the agent can pull in full
    skill bodies on demand.
    """
    catalog = _build_full_catalog()
    cache_key = _cache_key(catalog, query)
    cached = _cache_get(cache_key)

    if cached is not None:
        selected = cached
    else:
        try:
            selected = _select_skills_via_llm(query, catalog)
            _cache_put(cache_key, selected)
        except Exception:
            logger.warning('lookup_skill LLM selection failed', exc_info=True)
            return ''

    parts: list[str] = []
    for entry in selected:
        folder = entry.get('folder', '')
        skill_names = entry.get('skills', [])
        if not folder:
            continue
        content = load_folder(
            folder,
            all_skills=(skill_names == ['ALL']),
            selected_skills=skill_names if skill_names != ['ALL'] else None,
        )
        if content:
            parts.append(content)

    composed = '\n\n---\n\n'.join(parts)
    logger.info(
        'lookup_skill query=%r → %d sections, %d chars',
        query[:80],
        len(parts),
        len(composed),
    )
    return composed
