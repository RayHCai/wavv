"""LLM-based soft metric evaluation with failure mode classification."""

from __future__ import annotations

import json
import logging
from typing import Any

from app.core.constants import ModelName, TruncationLimit
from app.schemas.types import (
    CallBudget,
    FailureMode,
    SoftMetric,
    SoftMetricResult,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.llm_utils import (
    llm_tool_call,
    system_with_cache,
    truncate_text,
)
from app.services.agent.observability import AgentTracer
from app.services.agent.prompt_loader import load_prompt

logger = logging.getLogger(__name__)

_EVALUATE_TOOL = {
    'name': 'submit_evaluation',
    'description': (
        'Submit the evaluation results for all soft metrics and classify '
        'any failure mode.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['metric_results', 'overall_passed', 'score', 'feedback'],
        'properties': {
            'metric_results': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['metric_id', 'passed', 'reasoning'],
                    'properties': {
                        'metric_id': {'type': 'string'},
                        'passed': {'type': 'boolean'},
                        'reasoning': {'type': 'string'},
                        'bypass_accepted': {
                            'type': 'boolean',
                            'default': False,
                            'description': (
                                'True if the metric technically failed but the '
                                'agent provided acceptable reasoning.'
                            ),
                        },
                    },
                },
            },
            'overall_passed': {'type': 'boolean'},
            'score': {
                'type': 'integer',
                'minimum': 1,
                'maximum': 10,
            },
            'feedback': {'type': 'string'},
            'issues': {
                'type': 'array',
                'items': {'type': 'string'},
                'default': [],
            },
            'failure_mode': {
                'type': 'object',
                'description': (
                    'If overall_passed is false, classify WHY the run failed.'
                ),
                'properties': {
                    'mode': {
                        'type': 'string',
                        'enum': [
                            'bad_plan',
                            'bad_execution',
                            'insufficient_tools',
                            'ambiguous_input',
                        ],
                    },
                    'reasoning': {'type': 'string'},
                    'specific_failures': {
                        'type': 'array',
                        'items': {'type': 'string'},
                        'default': [],
                    },
                },
                'required': ['mode', 'reasoning'],
            },
        },
    },
}


def evaluate_soft_metrics(
    task: TaskRequest,
    output: dict[str, Any],
    soft_metrics: list[SoftMetric],
    scratch_pad: StructuredScratchPad,
    tracer: AgentTracer,
    call_budget: CallBudget | None = None,
    complexity: str = 'medium',
    parent_span: Any | None = None,
    citation_context: str = '',
) -> tuple[list[SoftMetricResult], FailureMode | None]:
    """Evaluate soft metrics via a single LLM call.

    Uses Haiku for easy/medium tasks with few metrics, Sonnet otherwise.
    Returns (metric_results, failure_mode).

    *citation_context* is an optional pre-formatted summary of the citation
    registry.  When provided it gives the evaluator visibility into what
    sources were actually retrieved, even when raw tool results were
    evicted from the executor context window.
    """
    if not soft_metrics:
        return [], None

    system_prompt = system_with_cache(load_prompt('evaluator'))

    # Build the metrics rubric
    metrics_text = _format_metrics_for_prompt(soft_metrics)

    # Build the evaluation context
    output_text = truncate_text(
        json.dumps(output, indent=2, default=str),
        max_chars=TruncationLimit.OUTPUT_JSON_LARGE,
    )
    # Use a generous limit for the evaluator so it sees the full
    # scratch pad including auto-captured sections (_task_comments,
    # _resource_ids) that may contain data the agent retrieved but
    # failed to synthesize into the output.
    _eval_sp_limit = max(TruncationLimit.SCRATCH_PAD_COMPACT, 6000)
    scratch_pad_text = scratch_pad.to_compact_summary(
        max_chars=_eval_sp_limit,
    )

    task_desc = task.task_description

    # Citation registry context: shows the evaluator what sources were
    # actually retrieved, independent of context eviction.
    _citation_section = ''
    if citation_context:
        _citation_section = (
            f'## Citation Registry (sources retrieved during execution)\n'
            f'{citation_context}\n\n'
        )

    user_message = (
        f'## Task\n{task_desc}\n\n'
        f'## Agent Output\n```json\n{output_text}\n```\n\n'
        f'## Scratch Pad State\n{scratch_pad_text}\n\n'
        + _citation_section
        + f'## Soft Metrics to Evaluate\n{metrics_text}\n\n'
        'Evaluate each metric. If the overall result is a failure, you MUST '
        'classify the failure mode (bad_plan / bad_execution / insufficient_tools '
        '/ ambiguous_input) with reasoning.\n\n'
        'Rules marked as breakable_with_reasoning can be bypassed if the '
        "agent's scratch pad shows sufficient justification for why the "
        'criterion could not be met.\n\n'
        'IMPORTANT: Check the scratch pad "extracted_values" section. '
        'If extracted_values contains substantive data directly relevant to '
        'the task that the agent failed to synthesize into the output, '
        'classify as bad_execution (the agent had the data but did not '
        'use it). Do NOT classify as bad_execution based solely on '
        '_task_comments or _resource_ids — those are auto-captured metadata '
        'and do not prove the agent successfully extracted usable data.'
    )

    # Use Haiku for simple evaluations, Sonnet for complex ones
    _simple_metric_threshold = 2
    _is_simple = (
        complexity in ('easy', 'medium')
        and len(soft_metrics) <= _simple_metric_threshold
    )
    model = ModelName.HAIKU if _is_simple else ModelName.SONNET

    try:
        tool_input = llm_tool_call(
            model=model,
            max_tokens=4096,
            messages=[{'role': 'user', 'content': user_message}],
            system=system_prompt,
            tool_schema=_EVALUATE_TOOL,
            tool_name='submit_evaluation',
            call_budget=call_budget,
            tracer=tracer,
            trace_name='soft_evaluate',
            parent_span=parent_span,
        )

        if tool_input is not None:
            return _parse_evaluation(tool_input)

        logger.warning('Soft evaluator did not call submit_evaluation tool')
        return _default_pass(soft_metrics), None

    except Exception:
        logger.warning('Soft evaluator failed — defaulting to pass', exc_info=True)
        return _default_pass(soft_metrics), None


def _format_metrics_for_prompt(metrics: list[SoftMetric]) -> str:
    """Format soft metrics as a numbered rubric for the evaluator."""
    lines: list[str] = []
    for m in metrics:
        tag = 'REQUIRED' if m.severity == 'required' else 'ADVISORY'
        breakable = ' [breakable with reasoning]' if m.breakable_with_reasoning else ''
        lines.append(
            f'- **[{m.metric_id}]** ({tag}{breakable}): {m.description}\n'
            f'  Check: {m.check_instruction}'
        )
    return '\n'.join(lines)


def _parse_evaluation(
    tool_input: dict[str, Any],
) -> tuple[list[SoftMetricResult], FailureMode | None]:
    """Parse the LLM's submit_evaluation tool call into typed results."""
    metric_results: list[SoftMetricResult] = []
    for mr in tool_input.get('metric_results', []):
        if not isinstance(mr, dict):
            logger.warning(
                'Skipping non-dict metric_result entry: %s', type(mr).__name__
            )
            continue
        metric_results.append(
            SoftMetricResult(
                metric_id=mr.get('metric_id', ''),
                passed=mr.get('passed', True),
                reasoning=mr.get('reasoning', ''),
                bypass_accepted=mr.get('bypass_accepted', False),
            )
        )

    failure_mode: FailureMode | None = None
    fm_data = tool_input.get('failure_mode')
    if fm_data and not tool_input.get('overall_passed', True):
        # LLM sometimes returns failure_mode as a bare string instead of dict
        if isinstance(fm_data, str):
            fm_data = {'mode': 'bad_execution', 'reasoning': fm_data}
        failure_mode = FailureMode(
            mode=fm_data.get('mode', 'bad_execution'),
            reasoning=fm_data.get('reasoning', ''),
            specific_failures=fm_data.get('specific_failures', []),
        )

    return metric_results, failure_mode


def _default_pass(metrics: list[SoftMetric]) -> list[SoftMetricResult]:
    """Return all-pass results as a fallback."""
    return [
        SoftMetricResult(
            metric_id=m.metric_id,
            passed=True,
            reasoning='Evaluation skipped (default pass)',
        )
        for m in metrics
    ]
