"""Generate-critique-revise cycle for agent output.

After the executor produces output but before lifecycle evaluation, this
module runs a lightweight critique (Haiku) followed by a conditional
revision (Sonnet).  The critique checks the output against the original
goal and success criteria; the revision addresses identified issues.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.core.constants import ModelName
from app.schemas.types import (
    CallBudget,
    PlanOutput,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.json_utils import strip_json_fences
from app.services.agent.llm_utils import (
    extract_text,
    extract_tool_call,
    traced_llm_call,
    truncate_text,
)

logger = logging.getLogger(__name__)

_CRITIQUE_MODEL = ModelName.HAIKU
_REVISE_MODEL = ModelName.SONNET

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
                'items': {'type': 'string'},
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


def critique_and_revise(  # noqa: PLR0911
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
    if call_budget is not None and call_budget.remaining < 3:  # noqa: PLR2004
        return output

    # ----- Critique (Haiku) -----
    task_desc = task.input_context.get('task_description', '')[:1000]
    task_summary = plan.eval_criteria.task_summary
    output_text = truncate_text(
        json.dumps(output, indent=2, default=str),
        max_chars=10_000,
    )

    critique_prompt = (
        f'## Task\n{task_desc}\n\n'
        f'## Success Criteria\n{task_summary}\n\n'
        f'## Agent Output\n```json\n{output_text}\n```\n\n'
        'Review this output against the task and success criteria. '
        'List specific issues where the output falls short, is incomplete, '
        'or contains errors.\n\n'
        '**Citation format check:** Sources MUST be cited as inline [N] markers '
        '(e.g. "The rate is 21% [1].") with a corresponding `citations` array. '
        'Verbose inline references like "(source: chunk ..., doc ..., file ...)" '
        'are WRONG and must be flagged as an issue.\n\n'
        'If the output is satisfactory, set needs_revision to false.'
    )

    try:
        critique_response = traced_llm_call(
            model=_CRITIQUE_MODEL,
            max_tokens=1024,
            messages=[{'role': 'user', 'content': critique_prompt}],
            tools=[_CRITIQUE_TOOL],
            tool_choice={'type': 'tool', 'name': 'submit_critique'},
            call_budget=call_budget,
            tracer=tracer,
            trace_name='critique',
        )

        critique = extract_tool_call(critique_response, 'submit_critique')
        if critique is None:
            return output

        needs_revision = critique.get('needs_revision', False)
        issues = critique.get('issues', [])
        revision_instructions = critique.get('revision_instructions', '')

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
    if call_budget is not None and call_budget.remaining < 2:  # noqa: PLR2004
        return output

    # Build revision context with extracted values for reference
    extracted = ''
    if scratch_pad is not None:
        extracted = truncate_text(
            scratch_pad.read_section('extracted_values'),
            max_chars=5_000,
        )

    issues_text = '\n'.join(f'- {i}' for i in issues)
    revise_prompt = (
        f'## Original Output\n```json\n{output_text}\n```\n\n'
        f'## Issues to Fix\n{issues_text}\n\n'
    )
    if revision_instructions:
        revise_prompt += f'## Revision Instructions\n{revision_instructions}\n\n'
    if extracted:
        revise_prompt += f'## Available Evidence\n{extracted}\n\n'
    revise_prompt += (
        'Revise the output to address ALL listed issues. Maintain the exact '
        'same JSON schema. Output ONLY the revised JSON object — no prose, '
        'no commentary, no markdown fences.'
    )

    try:
        revise_response = traced_llm_call(
            model=_REVISE_MODEL,
            max_tokens=8192,
            messages=[{'role': 'user', 'content': revise_prompt}],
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
