"""Hierarchical skill discovery and loading.

Skills are markdown files organized in a folder hierarchy::

    skills/
    ├── _base.md              # Shared base instructions (always loaded)
    ├── excel/
    │   ├── _overview.md      # Folder-level TLDR + activation signals
    │   ├── tracing.md
    │   ├── tables.md
    │   └── manipulation.md
    ├── research/
    │   ├── _overview.md
    │   └── chat.md
    └── synthesis/
        ├── _overview.md
        └── notice_response.md

Discovery rules:
    1. ``_base.md`` is ALWAYS included.
    2. Each subfolder's ``_overview.md`` is loaded when the folder is activated.
    3. Individual skill docs within a folder are loaded when the folder is
       activated via rule-based keyword matching against activation signals.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re as _re_module
from pathlib import Path
from typing import TYPE_CHECKING, Any

import anthropic

from agent_runtime.prompt_loader import load_prompt

if TYPE_CHECKING:
    from agent_runtime.observability import AgentTracer

logger = logging.getLogger(__name__)

_SKILLS_DIR = Path(__file__).parent
_client = anthropic.Anthropic()

_DEFAULT_SKILL_ROUTER_MODEL = 'claude-haiku-4-5-20251001'
_TOP_N_SKILLS = 3  # Keep top-N folders by confidence instead of union-loading all
_MIN_CONFIDENCE = 0.3  # Drop folders below this threshold entirely
_ROUTING_CACHE_MAX_ENTRIES = 500

# ---------------------------------------------------------------------------
# Persistent routing cache (file-based, content-addressed)
# ---------------------------------------------------------------------------

_ROUTING_CACHE_DIR: Path | None = None


def _cache_dir() -> Path:
    """Return (and lazily create) the persistent routing cache directory."""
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
    """Read cached routing result. Returns None on miss or error."""
    path = _cache_dir() / f'{key}.json'
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if isinstance(data, list):
            logger.debug('Routing cache hit: %s', key[:12])
            return data
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        pass
    return None


def _cache_put(key: str, result: list[dict[str, Any]]) -> None:
    """Write routing result to cache. Prunes oldest entries if over limit."""
    cache = _cache_dir()
    path = cache / f'{key}.json'
    try:
        path.write_text(json.dumps(result), encoding='utf-8')
    except OSError:
        logger.debug('Failed to write routing cache entry', exc_info=True)
        return

    # Prune if over limit
    try:
        entries = sorted(cache.glob('*.json'), key=lambda p: p.stat().st_mtime)
        excess = len(entries) - _ROUTING_CACHE_MAX_ENTRIES
        if excess > 0:
            for old in entries[:excess]:
                old.unlink(missing_ok=True)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# Skill catalog (built once from markdown files, cached)
# ---------------------------------------------------------------------------

_cached_catalog: str | None = None


def _build_skill_catalog() -> str:
    """Scan skill folders and build a catalog for the LLM router.

    The catalog includes the full ``_overview.md`` content for each folder
    so the LLM can determine relevancy directly.  Cached after first call.
    """
    global _cached_catalog  # noqa: PLW0603
    if _cached_catalog is not None:
        return _cached_catalog

    catalog_parts: list[str] = []

    for folder_path in sorted(_SKILLS_DIR.iterdir()):
        if not folder_path.is_dir() or folder_path.name.startswith('_'):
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

    _cached_catalog = '\n\n'.join(catalog_parts)
    return _cached_catalog


# ---------------------------------------------------------------------------
# LLM-based skill selection
# ---------------------------------------------------------------------------

_SELECT_SKILLS_TOOL: dict = {
    'name': 'select_skills',
    'description': (
        'Evaluate ALL skill folders against this task. For each folder, '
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
    dicts ranked by confidence descending.
    On failure, returns an empty list (caller handles fallback).
    """
    model = router_model or _DEFAULT_SKILL_ROUTER_MODEL

    user_message = f'# Task context\n{context_text}\n\n# Available skills\n{catalog}'

    response = _client.messages.create(
        model=model,
        max_tokens=512,
        system=[
            {
                'type': 'text',
                'text': _ROUTER_SYSTEM,
                'cache_control': {'type': 'ephemeral'},
            }
        ],
        tools=[_SELECT_SKILLS_TOOL],
        tool_choice={'type': 'any'},
        messages=[{'role': 'user', 'content': user_message}],
    )

    if tracer is not None:
        tracer.llm_call(
            model=model,
            prompt=[{'role': 'user', 'content': user_message}],
            response=[b.model_dump() for b in response.content],
            name='skill-routing',
            parent=parent_span,
            usage=response.usage,
        )

    for block in response.content:
        if block.type == 'tool_use' and block.name == 'select_skills':
            return block.input.get('selected_folders', [])

    return []


# ---------------------------------------------------------------------------
# Loading helpers
# ---------------------------------------------------------------------------


def _read_md(path: Path) -> str:
    """Read a markdown skill file.  Returns empty string if missing."""
    try:
        return path.read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        logger.warning('Skill file not found: %s', path)
        return ''


# ---------------------------------------------------------------------------
# Rule-based skill selection (replaces LLM routing for discover_and_load)
# ---------------------------------------------------------------------------

_STOP_WORDS = frozenset(
    {
        'the',
        'and',
        'for',
        'with',
        'that',
        'this',
        'from',
        'task',
        'requires',
        'are',
        'has',
        'have',
        'been',
        'not',
        'any',
        'all',
        'its',
        'but',
        'into',
        'use',
        'used',
        'using',
        'when',
        'must',
        'may',
        'can',
        'does',
        'did',
        'should',
        'will',
        'would',
        'could',
        'also',
        'about',
        'than',
    }
)

_cached_activation_rules: dict[str, list[str]] | None = None


def _parse_activation_signals() -> dict[str, list[str]]:
    """Parse 'When to Activate' sections from ``_overview.md`` files.

    Returns a dict mapping folder name to a list of lowercased signal
    phrases extracted from the bullet points.  Cached after first call.
    """
    global _cached_activation_rules  # noqa: PLW0603
    if _cached_activation_rules is not None:
        return _cached_activation_rules

    rules: dict[str, list[str]] = {}
    for folder_path in sorted(_SKILLS_DIR.iterdir()):
        if not folder_path.is_dir() or folder_path.name.startswith('_'):
            continue
        if folder_path.name == 'system':
            continue  # infrastructure, not a task skill

        overview_text = _read_md(folder_path / '_overview.md')
        if not overview_text:
            continue

        # Extract "When to Activate" or "Activation signals" section
        activate_match = _re_module.search(
            r'##\s*(?:When to Activate|Activation signals)\s*\n(.*?)(?=\n##|\Z)',
            overview_text,
            _re_module.DOTALL,
        )
        if not activate_match:
            continue

        keywords: list[str] = []
        for raw_line in activate_match.group(1).strip().split('\n'):
            cleaned = raw_line.strip().lstrip('- ')
            if cleaned:
                keywords.append(cleaned.lower())

        if keywords:
            rules[folder_path.name] = keywords

    _cached_activation_rules = rules
    return rules


def _select_skills_by_rules(context_text: str) -> list[dict[str, Any]]:
    """Score skill folders using keyword matching against activation signals.

    Returns a list of ``{"folder": str, "confidence": float, "skills": list}``
    sorted by confidence descending.
    """
    rules = _parse_activation_signals()
    context_lower = context_text.lower()

    scores: list[dict[str, Any]] = []
    for folder, signal_phrases in rules.items():
        if not signal_phrases:
            continue

        match_count = 0
        for phrase in signal_phrases:
            _min_word_len = 3
            significant_words = [
                w
                for w in phrase.split()
                if len(w) >= _min_word_len and w not in _STOP_WORDS
            ]
            if not significant_words:
                continue
            word_hits = sum(1 for w in significant_words if w in context_lower)
            if word_hits >= max(1, len(significant_words) // 2):
                match_count += 1

        if match_count > 0:
            # Proportional: fraction of signal phrases matched.
            # Old formula (denominator * 0.3) saturated at ~2 matches
            # regardless of signal-phrase count, collapsing ranking into
            # a binary pass/fail instead of a meaningful gradient.
            confidence = round(match_count / max(1, len(signal_phrases)), 2)
            scores.append(
                {
                    'folder': folder,
                    'confidence': confidence,
                    'skills': ['ALL'],
                }
            )

    scores.sort(key=lambda e: e['confidence'], reverse=True)
    return scores


# ---------------------------------------------------------------------------
# Context text builder
# ---------------------------------------------------------------------------


def _build_context_text(task_description: str, input_context: dict[str, Any]) -> str:
    """Flatten task info into a single string for routing."""
    parts = [task_description]
    for v in input_context.values():
        if isinstance(v, str):
            parts.append(v)
        elif isinstance(v, list):
            for item in v:
                if isinstance(item, str):
                    parts.append(item)
    return ' '.join(parts)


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
        If True, load every ``.md`` file in the folder (used for role-based
        activation).
    selected_skills:
        Explicit list of sub-skill names to load (from the LLM router).
        When set, only these ``.md`` files are loaded. Ignored if
        *all_skills* is True.

    Returns
    -------
    Concatenated markdown content.
    """
    folder_path = _SKILLS_DIR / folder
    if not folder_path.is_dir():
        logger.warning('Skill folder not found: %s', folder_path)
        return ''

    parts: list[str] = []

    # Always load the overview
    overview_content = _read_md(folder_path / '_overview.md')
    if overview_content:
        parts.append(overview_content)

    # Load individual skills
    for md_file in sorted(folder_path.glob('*.md')):
        if md_file.name.startswith('_'):
            continue  # skip _overview.md and other private files

        if all_skills or (
            selected_skills is not None and md_file.stem in selected_skills
        ):
            content = _read_md(md_file)
            if content:
                parts.append(content)

    return '\n\n---\n\n'.join(parts)


def discover_and_load(
    task_description: str,
    input_context: dict[str, Any],
    *,
    allowed_tools: list[str] | None = None,
    tracer: AgentTracer | None = None,  # noqa: ARG001 — kept for API compat
    parent_span: Any | None = None,  # noqa: ARG001 — kept for API compat
) -> tuple[str, list[str]]:
    """Discover relevant skills and compose full instructions.

    This is the main entry point. It:
    1. Always loads ``_base.md``
    2. Uses rule-based keyword matching to activate folders
    3. Keeps top-N folders above min confidence
    4. Returns ``(composed_instructions, activated_folder_names)``

    Parameters
    ----------
    task_description:
        The user-facing task description.
    input_context:
        The task's input context dict.
    allowed_tools:
        Optional list of allowed tool names. Included in the context text
        as an additional signal for rule matching.
    """
    context_text = _build_context_text(task_description, input_context)

    # Add tool names to context for the LLM router
    if allowed_tools:
        context_text += ' ' + ' '.join(allowed_tools)

    sections: list[str] = []

    # 1. Base — always loaded
    base_content = load_base()
    if base_content:
        sections.append(base_content)

    # 2. Determine which folders to activate (rule-based keyword matching)
    activated_folders: dict[str, tuple[bool, list[str] | None]] = {}

    selected = _select_skills_by_rules(context_text)

    # 2b. Keep top-N folders by confidence — avoids context pollution from
    # union-loading all folders when a single low score appears.
    if selected:
        selected_sorted = sorted(
            selected, key=lambda e: e.get('confidence', 0.0), reverse=True
        )
        selected = [
            e
            for e in selected_sorted[:_TOP_N_SKILLS]
            if e.get('confidence', 0.0) >= _MIN_CONFIDENCE
        ]
        if not selected:
            # Safety: if nothing passes minimum threshold, keep the top 1
            selected = selected_sorted[:1]
            logger.info(
                'All skill scores below %.1f — keeping top-1: %s',
                _MIN_CONFIDENCE,
                selected[0].get('folder', '?'),
            )

    for entry in selected:
        folder = entry.get('folder', '')
        skill_names = entry.get('skills', [])
        if not folder:
            continue
        if skill_names == ['ALL']:
            activated_folders[folder] = (True, None)
        else:
            activated_folders[folder] = (False, skill_names)

    logger.info(
        'Rule-based skill activation: folders=%s',
        {f: s for f, (_, s) in activated_folders.items()},
    )

    # 3. Load activated folders
    for folder, (all_skills, selected_skills) in activated_folders.items():
        content = load_folder(
            folder,
            all_skills=all_skills,
            selected_skills=selected_skills,
        )
        if content:
            sections.append(content)

    composed = '\n\n---\n\n'.join(sections)

    logger.info(
        'Composed skill instructions: %d sections, %d chars, folders=%s',
        len(sections),
        len(composed),
        list(activated_folders),
    )

    return composed, list(activated_folders)


def lookup_skill(query: str) -> str:
    """Find and return skill content matching a free-text query.

    Uses Haiku to match the query against the skill catalog, then loads
    and returns the matched skill documents.  Called by the ``lookup_skill``
    tool during execution so the agent can discover guidance on demand.
    """
    catalog = _build_skill_catalog()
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


def list_available_skills() -> dict[str, list[str]]:
    """List all available skill folders and their skill files.

    Returns
    -------
    Dict mapping folder names to lists of skill file names (excluding _overview.md).
    """
    result: dict[str, list[str]] = {}
    for folder_path in sorted(_SKILLS_DIR.iterdir()):
        if folder_path.is_dir() and not folder_path.name.startswith('_'):
            skills = [
                f.stem
                for f in sorted(folder_path.glob('*.md'))
                if not f.name.startswith('_')
            ]
            result[folder_path.name] = skills
    return result
