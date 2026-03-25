"""Plan validation for free-form execution strategies.

Validates that a plan has sufficient substance, references available
context, and mentions intended tools — catching low-quality plans before
expensive execution begins.

Thresholds can be overridden via task-level config overrides.
"""

from __future__ import annotations

from typing import Any

from shared.types import SkillFrontmatter

_DEFAULT_MIN_PLAN_LENGTH = 100  # characters — a single sentence is ~60-80 chars
_DEFAULT_MIN_PLAN_WORDS = 20

# Common aliases so the plan can say "excel" instead of "file_excel", etc.
_TOOL_ALIASES: dict[str, list[str]] = {
    'download_file': ['download'],
    'file_excel': ['excel', 'spreadsheet'],
    'file_word': ['word', 'docx'],
    'file_pdf': ['pdf'],
    'python3': ['python', 'script', 'code'],
    'bash': ['bash', 'command', 'shell'],
    'mcp_client': ['mcp', 'search', 'conversation', 'rag'],
    'spawn_sub_agent': ['sub-agent', 'sub_agent', 'delegate'],
}


def _build_aliases(
    skill_frontmatter: SkillFrontmatter | None,
) -> dict[str, list[str]]:
    """Merge static aliases with skill config tool declarations."""
    merged = dict(_TOOL_ALIASES)
    if skill_frontmatter is None:
        return merged
    for decl in skill_frontmatter.tools:
        # Each ToolDeclaration can add aliases via its capabilities or name
        if decl.name and decl.name not in merged:
            merged[decl.name] = []
    return merged


def validate_plan(
    plan_text: str,
    *,
    input_context: dict[str, Any] | None = None,
    allowed_tools: list[str] | None = None,
    skill_frontmatter: SkillFrontmatter | None = None,
    **_kwargs: object,
) -> list[str]:
    """Validate a free-form plan text.

    Returns a list of error strings.  An empty list means the plan is valid.
    Accepts and ignores extra keyword arguments for backward compatibility.

    Checks:
    1. Plan is non-empty.
    2. Plan has minimum substance (not a single sentence).
    3. Plan references at least one resource ID when context IDs are available.
    4. Plan mentions at least one tool from the allowed_tools list.
    """
    errors: list[str] = []

    if not plan_text or not plan_text.strip():
        return ['Plan is empty']

    stripped = plan_text.strip()

    # Resolve thresholds from skill config or defaults
    min_length = _DEFAULT_MIN_PLAN_LENGTH
    min_words = _DEFAULT_MIN_PLAN_WORDS
    if skill_frontmatter is not None:
        if skill_frontmatter.planner.plan_min_length is not None:
            min_length = skill_frontmatter.planner.plan_min_length
        if skill_frontmatter.planner.plan_min_words is not None:
            min_words = skill_frontmatter.planner.plan_min_words

    # ---- Substance check -----------------------------------------------
    if len(stripped) < min_length:
        errors.append(
            f'Plan is too short ({len(stripped)} chars, minimum {min_length}). '
            'Provide a more detailed execution strategy.'
        )

    word_count = len(stripped.split())
    if word_count < min_words:
        errors.append(
            f'Plan has only {word_count} words (minimum {min_words}). '
            'Describe concrete steps, tools to use, and expected outputs.'
        )

    # ---- Context reference check ----------------------------------------
    # Check that the plan references at least one resource ID from input_context
    if input_context:
        all_ids: list[str] = []
        for key in ('document_ids', 'task_ids', 'project_ids'):
            all_ids.extend(input_context.get(key, []))

        if all_ids:
            plan_lower = stripped.lower()
            has_context_ref = any(rid.lower() in plan_lower for rid in all_ids)
            # Also check for generic references to "document", "task", "project"
            if not has_context_ref:
                has_context_ref = any(
                    kw in plan_lower
                    for kw in ('document', 'task id', 'project', 'resource')
                )
            if not has_context_ref:
                errors.append(
                    'Plan does not reference any resource IDs or context '
                    'artifacts. The plan should mention specific documents '
                    'or data sources it intends to use.'
                )

    # ---- Tool reference check -------------------------------------------
    if allowed_tools:
        aliases = _build_aliases(skill_frontmatter)
        plan_lower = stripped.lower()
        has_tool_ref = False
        for tool in allowed_tools:
            if tool.lower() in plan_lower:
                has_tool_ref = True
                break
            for alias in aliases.get(tool, []):
                if alias in plan_lower:
                    has_tool_ref = True
                    break
            if has_tool_ref:
                break
        if not has_tool_ref:
            errors.append(
                'Plan does not mention any specific tools it intends to use. '
                f'Available tools: {allowed_tools}. The plan should describe '
                'what tools will be used and for what purpose.'
            )

    return errors
