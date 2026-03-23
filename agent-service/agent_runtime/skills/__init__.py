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
    3. Individual skill docs within a folder are loaded when their activation
       keywords match the task context.
    4. A ``role`` string (e.g. ``"analysis"``, ``"drafting"``, ``"research"``)
       maps deterministically to a set of folders, overriding keyword matching.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_SKILLS_DIR = Path(__file__).parent

# ---------------------------------------------------------------------------
# Activation keyword maps
# ---------------------------------------------------------------------------

# Folder-level: if ANY keyword matches, the entire folder is activated
# (its _overview.md is loaded and individual skills are checked).
_FOLDER_KEYWORDS: dict[str, list[str]] = {
    'excel': [
        'excel',
        'xlsx',
        'workpaper',
        'spreadsheet',
        'cell',
        'formula',
        'openpyxl',
        'sheet',
        'column',
        'row',
        'file_excel',
        'extract_excel_data',
        'python3',
        'calculation_trail',
        'subset_sum',
        'trace_formula',
    ],
    'research': [
        'search',
        'find',
        'locate',
        'retrieve',
        'lookup',
        'look up',
        'mcp_',
        'create_conversation',
        'document search',
        'irc',
        'treasury regulation',
        'revenue procedure',
        'rag',
        'statutory',
        'conformity',
        'decoupling',
        'mcp_client',
    ],
    'synthesis': [
        'draft',
        'response letter',
        'synthesize',
        'synthesis',
        'assemble',
        'produce output',
        'generate response',
        'notice response',
        'correspondence',
        'deliverable',
    ],
}

# Skill-level: within an activated folder, individual skills are loaded
# if ANY of their keywords match. _overview.md is always loaded for an
# activated folder.
_SKILL_KEYWORDS: dict[str, dict[str, list[str]]] = {
    'excel': {
        'tracing.md': [
            'trace',
            'tracing',
            'challenged_amount',
            'decompos',
            'subset_sum',
            'component_values',
            'calculation_trail',
            'verify amount',
            'aggregat',
            'other line',
        ],
        'tables.md': [
            'table',
            'layout',
            'header',
            'merged cell',
            'orientation',
            'multi-sheet',
            'column-per-state',
            'row-per-state',
            'fuzzy_match_header',
            'non-standard',
        ],
        'manipulation.md': [
            'extract',
            'read',
            'filter',
            'range',
            'cell_range',
            'extract_labeled_column',
            'extract_excel_data',
            'download',
            'inspect',
        ],
    },
    'research': {
        'company_knowledge.md': [
            'workpaper',
            'tax return',
            'document',
            'client',
            'internal',
            'entity',
            'filed',
            'schedule',
            'create_conversation',
        ],
        'mcp_search.md': [
            'irc',
            'treasury',
            'regulation',
            'statute',
            'external search',
            'tax law',
            'conformity',
            'revenue procedure',
            'revenue ruling',
            'state law',
            'code section',
        ],
    },
    'synthesis': {
        'notice_response.md': [
            'notice',
            'response letter',
            'draft',
            'cp2000',
            'deficiency',
            'assessment',
            'penalty',
            'correspondence',
            'tax notice',
        ],
    },
}

# Role-to-folder mapping: deterministic folder activation by role.
# When a role is specified (e.g. for sub-agents), these folders are
# activated unconditionally, and ALL skills within them are loaded.
_ROLE_FOLDERS: dict[str, list[str]] = {
    'analysis': ['excel', 'research'],
    'drafting': ['synthesis', 'research'],
    'research': ['research'],
}


# ---------------------------------------------------------------------------
# Loading helpers
# ---------------------------------------------------------------------------


def _read_md(path: Path) -> str:
    """Read a markdown file, returning empty string if missing."""
    try:
        return path.read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        logger.warning('Skill file not found: %s', path)
        return ''


def _normalize_text(text: str) -> str:
    """Lowercase for keyword matching."""
    return text.lower()


def _matches_any(text: str, keywords: list[str]) -> bool:
    """Check if any keyword appears in text (case-insensitive)."""
    normalized = _normalize_text(text)
    return any(kw in normalized for kw in keywords)


def _build_context_text(task_description: str, input_context: dict[str, Any]) -> str:
    """Flatten task info into a single string for keyword matching."""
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
    folder: str, *, all_skills: bool = False, context_text: str = ''
) -> str:
    """Load skills from a folder.

    Parameters
    ----------
    folder:
        Folder name (e.g. ``"excel"``, ``"research"``).
    all_skills:
        If True, load every ``.md`` file in the folder (used for role-based
        activation). If False, use keyword matching against *context_text*.
    context_text:
        Combined task description + input context for keyword matching.

    Returns
    -------
    Concatenated markdown content (overview first, then matched skills).
    """
    folder_path = _SKILLS_DIR / folder
    if not folder_path.is_dir():
        logger.warning('Skill folder not found: %s', folder_path)
        return ''

    parts: list[str] = []

    # Always load the overview
    overview = _read_md(folder_path / '_overview.md')
    if overview:
        parts.append(overview)

    # Load individual skills
    skill_keywords = _SKILL_KEYWORDS.get(folder, {})
    for md_file in sorted(folder_path.glob('*.md')):
        if md_file.name.startswith('_'):
            continue  # skip _overview.md and other private files

        if all_skills:
            content = _read_md(md_file)
            if content:
                parts.append(content)
        else:
            keywords = skill_keywords.get(md_file.name, [])
            if keywords and _matches_any(context_text, keywords):
                content = _read_md(md_file)
                if content:
                    parts.append(content)

    return '\n\n---\n\n'.join(parts)


def discover_and_load(
    task_description: str,
    input_context: dict[str, Any],
    *,
    role: str | None = None,
    allowed_tools: list[str] | None = None,
) -> str:
    """Discover relevant skills and compose full instructions.

    This is the main entry point. It:
    1. Always loads ``_base.md``
    2. Activates folders by role (deterministic) or keyword matching
    3. Loads individual skills by keyword matching within activated folders
    4. Returns the composed instruction string

    Parameters
    ----------
    task_description:
        The user-facing task description.
    input_context:
        The task's input context dict.
    role:
        Optional role identifier (e.g. ``"analysis"``, ``"drafting"``).
        When set, uses deterministic folder activation via ``_ROLE_FOLDERS``.
    allowed_tools:
        Optional list of allowed tool names. Used as additional signal
        for folder activation (e.g. ``"file_excel"`` activates the excel folder).

    Returns
    -------
    Composed markdown instructions string.
    """
    context_text = _build_context_text(task_description, input_context)

    # Add tool names to context for matching
    if allowed_tools:
        context_text += ' ' + ' '.join(allowed_tools)

    sections: list[str] = []

    # 1. Base — always loaded
    base = load_base()
    if base:
        sections.append(base)

    # 2. Determine which folders to activate
    activated_folders: dict[str, bool] = {}  # folder -> all_skills flag

    if role and role in _ROLE_FOLDERS:
        # Role-based: deterministic activation, load all skills in folder
        for folder in _ROLE_FOLDERS[role]:
            activated_folders[folder] = True
        logger.info(
            'Role-based skill activation: role=%s folders=%s',
            role,
            list(activated_folders),
        )
    else:
        # Keyword-based: scan context for folder activation signals
        for folder, keywords in _FOLDER_KEYWORDS.items():
            if _matches_any(context_text, keywords):
                activated_folders[folder] = False  # keyword-selective loading
        logger.info(
            'Keyword-based skill activation: folders=%s', list(activated_folders)
        )

    # 3. Load activated folders
    for folder, all_skills in activated_folders.items():
        content = load_folder(folder, all_skills=all_skills, context_text=context_text)
        if content:
            sections.append(content)

    composed = '\n\n---\n\n'.join(sections)

    logger.info(
        'Composed skill instructions: %d sections, %d chars, folders=%s',
        len(sections),
        len(composed),
        list(activated_folders),
    )

    return composed


def get_role_folders() -> dict[str, list[str]]:
    """Return the role-to-folder mapping (for sub-agent prompt registry)."""
    return dict(_ROLE_FOLDERS)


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
