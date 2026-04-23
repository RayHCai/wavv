"""Lightweight mid-execution quality checkpoint via Haiku.

Runs at configurable intervals during the executor loop to verify the
agent is on track toward the plan's success criteria.  Non-fatal: if the
checkpoint call fails, execution continues uninterrupted.
"""

from __future__ import annotations

import logging
from typing import Any

from app.core.constants import ModelName, TruncationLimit
from app.schemas.types import (
    CallBudget,
    CheckpointResult,
    PlanOutput,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.llm_utils import (
    has_budget,
    llm_tool_call,
    system_with_cache,
)

logger = logging.getLogger(__name__)

_CHECKPOINT_MODEL = ModelName.HAIKU

_CHECKPOINT_SYSTEM = system_with_cache(
    'You are a mid-execution quality checkpoint. Assess whether the agent is '
    'on track to meet the success criteria given its current progress. If not, '
    'provide a specific actionable suggestion to get back on track.'
)

_CHECKPOINT_TOOL = {
    'name': 'submit_checkpoint',
    'description': 'Submit mid-execution checkpoint assessment.',
    'input_schema': {
        'type': 'object',
        'required': ['on_track', 'confidence'],
        'properties': {
            'on_track': {
                'type': 'boolean',
                'description': 'True if the agent appears to be making progress toward the goal.',
            },
            'confidence': {
                'type': 'string',
                'enum': ['high', 'medium', 'low'],
                'description': 'How confident is this assessment.',
            },
            'concerns': {
                'type': 'array',
                'items': {'type': 'string'},
                'default': [],
                'description': 'Specific concerns about the current trajectory.',
            },
            'suggestion': {
                'type': 'string',
                'default': '',
                'description': 'Actionable suggestion to get back on track.',
            },
        },
    },
}


def run_checkpoint(
    task: TaskRequest,
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad,
    round_num: int,
    max_rounds: int,
    call_budget: CallBudget | None,
    tracer: Any | None = None,
) -> CheckpointResult | None:
    """Run a lightweight checkpoint evaluation.

    Returns a CheckpointResult, or None if skipped or failed.
    """
    # Guard: preserve budget for execution
    if not has_budget(call_budget, 10):
        return None

    # Build a concise checkpoint prompt
    task_desc = task.task_description[: TruncationLimit.TASK_DESC_CHECKPOINT]
    task_summary = plan.eval_criteria.task_summary
    ev_count = scratch_pad.extracted_values_count()
    open_qs = scratch_pad.read_section('open_questions')
    hypothesis = scratch_pad.read_section('current_hypothesis')
    progress_pct = round((round_num + 1) / max(max_rounds, 1) * 100)

    prompt = (
        f'## Checkpoint — Round {round_num + 1}/{max_rounds} ({progress_pct}% through)\n\n'
        f'**Task:** {task_desc}\n\n'
        f'**Success criteria:** {task_summary}\n\n'
        f'**Progress:**\n'
        f'- Extracted values: {ev_count}\n'
        f'- Open questions: {open_qs[: TruncationLimit.CHECKPOINT_FIELD] if open_qs else "(none)"}\n'
        f'- Current hypothesis: {hypothesis[: TruncationLimit.CHECKPOINT_FIELD] if hypothesis else "(none)"}'
    )

    try:
        tool_input = llm_tool_call(
            model=_CHECKPOINT_MODEL,
            max_tokens=512,
            messages=[{'role': 'user', 'content': prompt}],
            system=_CHECKPOINT_SYSTEM,
            tool_schema=_CHECKPOINT_TOOL,
            tool_name='submit_checkpoint',
            call_budget=call_budget,
            tracer=tracer,
            trace_name='checkpoint',
        )

        if tool_input is None:
            return None

        result = CheckpointResult(
            round_num=round_num,
            on_track=tool_input.get('on_track', True),
            confidence=tool_input.get('confidence', 'medium'),
            concerns=tool_input.get('concerns', []),
            suggestion=tool_input.get('suggestion', ''),
        )

        logger.info(
            'Checkpoint at round %d: on_track=%s confidence=%s concerns=%d',
            round_num + 1,
            result.on_track,
            result.confidence,
            len(result.concerns),
        )
        return result  # noqa: TRY300

    except Exception:
        logger.warning(
            'Checkpoint evaluation failed at round %d — continuing',
            round_num + 1,
            exc_info=True,
        )
        return None
