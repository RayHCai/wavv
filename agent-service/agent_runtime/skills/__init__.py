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
    │   ├── company_knowledge.md
    │   └── mcp_search.md
    └── synthesis/
        ├── _overview.md
        └── notice_response.md

Discovery rules:
    1. ``_base.md`` is ALWAYS included.
    2. Each subfolder's ``_overview.md`` is loaded when the folder is activated.
    3. Individual skill docs within a folder are loaded when the LLM skill
       router selects them based on task context.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import anthropic

from agent_runtime.prompt_loader import load_prompt

logger = logging.getLogger(__name__)

_SKILLS_DIR = Path(__file__).parent
_client = anthropic.Anthropic()

_DEFAULT_SKILL_ROUTER_MODEL = 'claude-haiku-4-5-20251001'
_CONFIDENCE_THRESHOLD = 0.7  # Below this, union-load all folders as safety net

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
        system=_ROUTER_SYSTEM,
        tools=[_SELECT_SKILLS_TOOL],
        tool_choice={'type': 'any'},
        messages=[{'role': 'user', 'content': user_message}],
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


def _build_context_text(task_description: str, input_context: dict[str, Any]) -> str:
    """Flatten task info into a single string for the LLM router."""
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
) -> tuple[str, list[str]]:
    """Discover relevant skills and compose full instructions.

    This is the main entry point. It:
    1. Always loads ``_base.md``
    2. Uses LLM-based selection to activate folders and sub-skills
    3. If any selection has low confidence, union-loads all folders
    4. Returns ``(composed_instructions, activated_folder_names)``

    Parameters
    ----------
    task_description:
        The user-facing task description.
    input_context:
        The task's input context dict.
    allowed_tools:
        Optional list of allowed tool names. Included in the context text
        sent to the LLM router as an additional signal.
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

    # 2. Determine which folders to activate (LLM-based)
    activated_folders: dict[str, tuple[bool, list[str] | None]] = {}

    catalog = _build_skill_catalog()
    try:
        selected = _select_skills_via_llm(
            context_text,
            catalog,
        )
    except Exception:
        logger.warning(
            'LLM skill selection failed — falling back to all skills',
            exc_info=True,
        )
        # Fallback: activate all folders with all skills
        selected = [
            {'folder': f.name, 'skills': ['ALL'], 'confidence': 0.0}
            for f in sorted(_SKILLS_DIR.iterdir())
            if f.is_dir() and not f.name.startswith('_')
        ]

    # 2b. Confidence-based fallback: if any selection is below threshold,
    # union-load all non-system folders as a safety net.  Over-loading is
    # cheaper than missing a critical skill.
    has_low_confidence = any(
        entry.get('confidence', 1.0) < _CONFIDENCE_THRESHOLD for entry in selected
    )
    if has_low_confidence and selected:
        all_folder_names = {
            f.name
            for f in sorted(_SKILLS_DIR.iterdir())
            if f.is_dir() and not f.name.startswith('_') and f.name != 'system'
        }
        selected_folder_names = {entry.get('folder', '') for entry in selected}
        missing = all_folder_names - selected_folder_names

        if missing:
            logger.info(
                'Low-confidence routing detected — union-loading %d additional folders: %s',
                len(missing),
                sorted(missing),
            )
            for folder_name in sorted(missing):
                selected.append(
                    {
                        'folder': folder_name,
                        'skills': ['ALL'],
                        'confidence': 0.0,
                    }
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
        'LLM-based skill activation: folders=%s',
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
    try:
        selected = _select_skills_via_llm(query, catalog)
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
