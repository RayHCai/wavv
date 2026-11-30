"""Generate-critique-revise cycle for agent output.

After the executor produces output but before lifecycle evaluation, this
module runs a lightweight critique (Haiku) followed by a conditional
revision (Sonnet).  The critique checks the output against the original
goal and success criteria; the revision addresses identified issues.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.core.constants import ModelName, TruncationLimit
from app.schemas.types import (
    CallBudget,
    PlanOutput,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.json_utils import strip_json_fences
from app.services.agent.llm_utils import (
    extract_text,
    has_budget,
    llm_tool_call,
    system_with_cache,
    traced_llm_call,
    truncate_text,
)

logger = logging.getLogger(__name__)

_PLACEHOLDER_RE = re.compile(
    r'\b(TBD|TODO|PLACEHOLDER|N/?A|unknown|not\s+found|pending)\b', re.IGNORECASE
)

# Detect monetary amounts ($1,234 / $1,234.56 / $1M etc.) and large bare numbers.
# Outputs with multiple distinct amounts have higher internal-inconsistency risk
# and should not skip critique.
_MONETARY_RE = re.compile(
    r'\$[\d,]+(?:\.\d+)?(?:\s*[MBKmk](?:illion|illion)?)?'
    r'|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b'
)
_NUMERIC_CRITIQUE_THRESHOLD = 3  # distinct amounts → force critique

_CRITIQUE_MODEL = ModelName.HAIKU
_REVISE_MODEL = ModelName.SONNET

_CRITIQUE_SYSTEM = system_with_cache(
    'You are a quality reviewer. Review the agent output against the task '
    'and success criteria. List specific issues where the output falls short, '
    'is incomplete, or contains errors.\n\n'
    '**Arithmetic self-consistency check:** If the output states that a total '
    'is composed of specific components (e.g. "X consists of A + B + C"), '
    'verify the components actually sum to the stated total. Similarly, check '
    'that percentages sum to 100% when they should, and that subtotals match '
    'their parent totals. Flag any arithmetic mismatches as critical issues.\n\n'
    '**Citation format check:** Sources MUST be cited as inline [N] markers '
    '(e.g. "The rate is 21% [1]."). Raw chunk metadata (chunk_id=, score=, '
    'document filenames as inline attribution) must never appear in '
    'output_text.\n\n'
    'If the output is satisfactory, set needs_revision to false.'
)

_REVISE_SYSTEM = system_with_cache(
    'You are an output revision engine. Given an original JSON output and a '
    'list of issues, revise the output to address ALL listed issues. Output '
    'ONLY the revised JSON object — no prose, no commentary, no markdown '
    'fences.\n\n'
    'The output MUST be a JSON object with these exact top-level fields:\n'
    '- "output_text" (string): the main answer text with inline [N] citations\n'
    '- "output_docs" (string array): document IDs referenced\n'
    '- "uncertainty_items" (array): unresolved gaps, empty if none\n\n'
    'Do NOT include a "citations" field — the harness populates it '
    'automatically from the citation registry by matching [N] markers.\n\n'
    'CRITICAL: The main answer field MUST be named "output_text". Do NOT use '
    '"content", "text", "answer", or any other field name.\n\n'
    'Word budget guidance (same caps as executor):\n'
    '- Lookup answers: ~300 words\n'
    '- Analytical answers: ~2000 words\n'
    '- Document drafts: follow skill structure, no word cap\n'
    'Uncertainty markers ([DRAFT — REQUIRES REVIEW]) do not count against '
    'word budgets. Do not trim gap disclosures to meet length targets.'
)

_ISSUE_TYPES = ['data_gap', 'citation_format', 'arithmetic', 'completeness', 'style']

_CRITIQUE_TOOL = {
    'name': 'submit_critique',
    'description': 'Submit critique of the agent output.',
    'input_schema': {
        'type': 'object',
        'required': ['needs_revision', 'issues'],
        'properties': {
            'needs_revision': {
                'type': 'boolean',
                'description': 'True if the output has issues worth fixing.',
            },
            'issues': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['text', 'issue_type'],
                    'properties': {
                        'text': {
                            'type': 'string',
                            'description': 'Description of the issue.',
                        },
                        'issue_type': {
                            'type': 'string',
                            'enum': _ISSUE_TYPES,
                            'description': (
                                'Category: data_gap (missing data that '
                                'requires retrieval), citation_format, '
                                'arithmetic, completeness, style.'
                            ),
                        },
                    },
                },
                'description': 'Specific issues where the output falls short.',
            },
            'revision_instructions': {
                'type': 'string',
                'default': '',
                'description': 'Precise instructions for how to revise the output.',
            },
        },
    },
}


def critique_and_revise(  # noqa: PLR0911, PLR0915
    output: dict[str, Any],
    task: TaskRequest,
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad | None,
    call_budget: CallBudget | None,
    tracer: Any | None = None,
) -> dict[str, Any]:
    """Run critique then conditional revise on the output.

    Returns the (possibly revised) output dict.  If anything fails, returns
    the original output unchanged.
    """
    if not has_budget(call_budget, 3):
        return output

    # ----- Heuristic pre-check: skip critique if output looks clean -----
    if _output_looks_clean(output, plan, scratch_pad):
        logger.info('Critique skipped — output passes heuristic pre-check')
        return output

    # ----- Critique (Haiku) -----
    task_desc = task.task_description[: TruncationLimit.TASK_DESC_CRITIQUE]
    task_summary = plan.eval_criteria.task_summary
    output_text = truncate_text(
        json.dumps(output, indent=2, default=str),
        max_chars=TruncationLimit.OUTPUT_JSON_MEDIUM,
    )

    critique_prompt = (
        f'## Task\n{task_desc}\n\n'
        f'## Success Criteria\n{task_summary}\n\n'
        f'## Agent Output\n```json\n{output_text}\n```'
    )

    try:
        critique = llm_tool_call(
            model=_CRITIQUE_MODEL,
            max_tokens=1024,
            messages=[{'role': 'user', 'content': critique_prompt}],
            system=_CRITIQUE_SYSTEM,
            tool_schema=_CRITIQUE_TOOL,
            tool_name='submit_critique',
            call_budget=call_budget,
            tracer=tracer,
            trace_name='critique',
        )

        if critique is None:
            return output

        needs_revision = critique.get('needs_revision', False)
        raw_issues = critique.get('issues', [])
        revision_instructions = critique.get('revision_instructions', '')

        # Normalize issues: support both string[] and {text, issue_type}[]
        issues: list[str] = []
        for item in raw_issues:
            if isinstance(item, str):
                issues.append(item)
            elif isinstance(item, dict):
                issues.append(item.get('text', str(item)))

        if not needs_revision or not issues:
            logger.info('Critique: output satisfactory, no revision needed')
            return output

        logger.info('Critique found %d issues, attempting revision', len(issues))

    except Exception:
        logger.warning(
            'Critique step failed — returning original output', exc_info=True
        )
        return output

    # ----- Revise (Sonnet) -----
    if not has_budget(call_budget, 2):
        return output

    # Build revision context with extracted values for reference
    extracted = ''
    if scratch_pad is not None:
        extracted = truncate_text(
            scratch_pad.read_section('extracted_values'),
            max_chars=TruncationLimit.EXTRACTED_VALUES,
        )

    issues_text = '\n'.join(f'- {i}' for i in issues)
    revise_prompt = (
        f'## Original Output\n```json\n{output_text}\n```\n\n'
        f'## Issues to Fix\n{issues_text}\n\n'
    )
    if revision_instructions:
        revise_prompt += f'## Revision Instructions\n{revision_instructions}\n\n'
    if extracted:
        revise_prompt += f'## Available Evidence\n{extracted}'

    try:
        revise_response = traced_llm_call(
            model=_REVISE_MODEL,
            max_tokens=4096,
            messages=[{'role': 'user', 'content': revise_prompt}],
            system=_REVISE_SYSTEM,
            call_budget=call_budget,
            tracer=tracer,
            trace_name='revise',
        )

        # Extract revised output
        revised_text = extract_text(revise_response)

        if not revised_text.strip():
            return output

        # Parse as JSON
        cleaned = strip_json_fences(revised_text)

        revised = json.loads(cleaned)
        if isinstance(revised, dict):
            # Normalize common field name mistakes from revision
            if 'content' in revised and 'output_text' not in revised:
                revised['output_text'] = revised.pop('content')
            if 'text' in revised and 'output_text' not in revised:
                revised['output_text'] = revised.pop('text')
            if 'answer' in revised and 'output_text' not in revised:
                revised['output_text'] = revised.pop('answer')
            logger.info(
                'Output revised successfully (%d issues addressed)', len(issues)
            )
            return revised

        logger.warning('Revised output is not a dict — keeping original')
        return output  # noqa: TRY300

    except (json.JSONDecodeError, ValueError):
        logger.warning('Failed to parse revised output as JSON — keeping original')
        return output
    except Exception:
        logger.warning(
            'Revision step failed — returning original output', exc_info=True
        )
        return output


def critique_only(
    output: dict[str, Any],
    task: TaskRequest,
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad | None,
    call_budget: CallBudget | None,
    tracer: Any | None = None,
) -> tuple[bool, list[str], str | None]:
    """Run Haiku critique WITHOUT revision. Returns issue analysis.

    Returns ``(needs_revision, issues_text_list, dominant_issue_type)``.
    ``dominant_issue_type`` is the most common issue_type among issues,
    or None if no issues or critique failed.
    """
    if not has_budget(call_budget, 2):
        return (False, [], None)

    if _output_looks_clean(output, plan, scratch_pad):
        return (False, [], None)

    task_desc = task.task_description[: TruncationLimit.TASK_DESC_CRITIQUE]
    task_summary = plan.eval_criteria.task_summary
    output_text = truncate_text(
        json.dumps(output, indent=2, default=str),
        max_chars=TruncationLimit.OUTPUT_JSON_MEDIUM,
    )

    critique_prompt = (
        f'## Task\n{task_desc}\n\n'
        f'## Success Criteria\n{task_summary}\n\n'
        f'## Agent Output\n```json\n{output_text}\n```'
    )

    try:
        critique = llm_tool_call(
            model=_CRITIQUE_MODEL,
            max_tokens=1024,
            messages=[{'role': 'user', 'content': critique_prompt}],
            system=_CRITIQUE_SYSTEM,
            tool_schema=_CRITIQUE_TOOL,
            tool_name='submit_critique',
            call_budget=call_budget,
            tracer=tracer,
            trace_name='critique_only',
        )

        if critique is None:
            return (False, [], None)

        needs_revision = critique.get('needs_revision', False)
        raw_issues = critique.get('issues', [])

        if not needs_revision or not raw_issues:
            return (False, [], None)

        # Parse issues and count types
        issues_text: list[str] = []
        type_counts: dict[str, int] = {}
        for item in raw_issues:
            if isinstance(item, str):
                issues_text.append(item)
            elif isinstance(item, dict):
                issues_text.append(item.get('text', str(item)))
                it = item.get('issue_type', 'completeness')
                type_counts[it] = type_counts.get(it, 0) + 1

        dominant = (
            max(type_counts, key=type_counts.get)  # type: ignore[arg-type]
            if type_counts
            else None
        )

        logger.info(
            'Critique-only: %d issues, dominant_type=%s',
            len(issues_text),
            dominant,
        )

    except Exception:
        logger.warning('Critique-only failed — returning clean', exc_info=True)
        return (False, [], None)
    else:
        return (True, issues_text, dominant)


def _output_looks_clean(
    output: dict[str, Any],
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad | None,
) -> bool:
    """Fast heuristic check — returns True if critique can be skipped.

    Checks: no placeholders, all required fields present, no open questions.
    """
    output_str = json.dumps(output, default=str)

    # Placeholder values present → needs critique
    if _PLACEHOLDER_RE.search(output_str):
        return False

    # Check required fields from hard metrics
    for hm in plan.eval_criteria.hard_metrics:
        if hm.metric_type == 'form_completeness':
            for field in hm.check_params.get('required_fields', []):
                val = output.get(field)
                if val is None or val in ('', []):
                    return False

    # Open questions remain → needs critique
    if scratch_pad is not None:
        open_qs = scratch_pad.read_section('open_questions')
        if open_qs and len(open_qs.strip().split('\n')) > 1:
            return False

    # Multiple distinct monetary/numeric values → needs arithmetic critique
    amounts = set(_MONETARY_RE.findall(output_str))
    return not len(amounts) >= _NUMERIC_CRITIQUE_THRESHOLD
