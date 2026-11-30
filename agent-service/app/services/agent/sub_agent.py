"""Sub-agent spawning with budget slicing, scoped context, and scratch pad promotion.

Supports both single sub-agent dispatch and parallel fan-out/fan-in patterns.
Sub-agents run their own lifecycle (plan → execute → evaluate) with:
- Budget slices carved from the parent's remaining allocation
- Scoped context (only the sub-task's goal + inputs, no parent bloat)
- Scratch pad promotion (findings flow back to parent)
- Optional sub-rubric evaluation (filtered from parent's eval criteria)
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.core.constants import TaskStatus
from app.schemas.types import (
    ExecutionBudgetAllocation,
    PlanEvalCriteria,
    StructuredScratchPad,
    SubAgentBudgetSlice,
    SubAgentResult,
    SubAgentSpec,
    TaskRequest,
    TaskResult,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Budget floor constants
# ---------------------------------------------------------------------------

_MIN_TOOL_ROUNDS = 5
_MIN_MCP_CALLS = 3
_MIN_LLM_CALLS = 5
_MIN_TIMEOUT_SECONDS = 60
_MAX_SINGLE_AGENT_FRACTION = 0.5  # single sub-agent can't take > 50% of remaining

# ---------------------------------------------------------------------------
# Tool schemas (exposed to the LLM during step execution)
# ---------------------------------------------------------------------------

TOOL_SCHEMA: dict = {
    'name': 'spawn_sub_agent',
    'description': (
        'Spawn a sub-agent to handle a specific sub-task. '
        'The sub-agent gets scoped context (only its task slice), '
        'runs its own execution loop with a budget slice from your pool, '
        'and promotes key findings to your scratch pad on completion. '
        'Use when a step requires distinctly different specialization '
        '(e.g. data analysis vs. letter drafting). '
        'Do not spawn sub-agents for simple sequential steps.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['goal'],
        'properties': {
            'goal': {
                'type': 'string',
                'description': 'What this sub-agent needs to produce.',
            },
            'inputs': {
                'type': 'array',
                'items': {},
                'description': (
                    'Document IDs or data objects scoped to this sub-task.'
                ),
            },
            'skill_hints': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Skills to pre-load for this sub-agent (e.g. "excel/excel").'
                ),
            },
            'eval_metric_ids': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Parent metric IDs this sub-agent should evaluate against.'
                ),
            },
        },
    },
}

PARALLEL_TOOL_SCHEMA: dict = {
    'name': 'spawn_sub_agents',
    'description': (
        'Spawn multiple sub-agents in parallel (fan-out/fan-in). '
        'Each sub-agent runs independently with its own budget slice. '
        'Results are collected and returned together. Use for independent '
        'work like extracting from N documents in parallel.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['agents'],
        'properties': {
            'agents': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['goal'],
                    'properties': {
                        'goal': {'type': 'string'},
                        'inputs': {'type': 'array', 'items': {}},
                        'skill_hints': {
                            'type': 'array',
                            'items': {'type': 'string'},
                        },
                        'eval_metric_ids': {
                            'type': 'array',
                            'items': {'type': 'string'},
                        },
                        'budget_fraction': {
                            'type': 'number',
                            'description': (
                                '0-1 fraction of remaining budget (0 = auto-split).'
                            ),
                        },
                    },
                },
                'description': 'List of sub-agent specifications.',
            },
        },
    },
}


# ---------------------------------------------------------------------------
# Helper functions
# ---------------------------------------------------------------------------


def slice_budget(
    parent_budget: ExecutionBudgetAllocation,
    *,
    fraction: float = 0.3,
    remaining_rounds: int | None = None,
) -> SubAgentBudgetSlice:
    """Carve a budget slice from the parent's allocation.

    Parameters
    ----------
    parent_budget:
        The parent executor's full budget allocation.
    fraction:
        Fraction of the parent budget to allocate (capped at 50%).
    remaining_rounds:
        If provided, budget is computed against remaining rounds instead
        of the total allocation.
    """
    fraction = min(fraction, _MAX_SINGLE_AGENT_FRACTION)

    base_rounds = (
        remaining_rounds
        if remaining_rounds is not None
        else parent_budget.max_tool_rounds
    )

    return SubAgentBudgetSlice(
        max_tool_rounds=max(_MIN_TOOL_ROUNDS, int(base_rounds * fraction)),
        max_mcp_calls=max(_MIN_MCP_CALLS, int(parent_budget.max_mcp_calls * fraction)),
        max_llm_calls=max(_MIN_LLM_CALLS, int(parent_budget.max_llm_calls * fraction)),
        timeout_seconds=max(
            _MIN_TIMEOUT_SECONDS,
            int(parent_budget.timeout_seconds * fraction),
        ),
    )


def derive_sub_rubric(
    parent_eval_criteria: PlanEvalCriteria,
    metric_ids: list[str],
) -> PlanEvalCriteria:
    """Filter parent evaluation criteria to only the metrics relevant to a sub-agent.

    If *metric_ids* is empty, returns empty criteria (sub-agent skips self-eval).
    """
    if not metric_ids:
        return PlanEvalCriteria(task_summary='Sub-agent evaluation skipped.')

    metric_id_set = set(metric_ids)
    return PlanEvalCriteria(
        task_summary=parent_eval_criteria.task_summary,
        hard_metrics=[
            m for m in parent_eval_criteria.hard_metrics if m.metric_id in metric_id_set
        ],
        soft_metrics=[
            m for m in parent_eval_criteria.soft_metrics if m.metric_id in metric_id_set
        ],
    )


def prepare_scoped_context(
    parent_task: TaskRequest,
    *,
    goal: str,
    inputs: list[Any] | None = None,
    parent_scratch_pad: StructuredScratchPad | None = None,
    skill_hints: list[str] | None = None,
    budget_slice: SubAgentBudgetSlice | None = None,
    eval_criteria_override: PlanEvalCriteria | None = None,
) -> TaskRequest:
    """Build a lean TaskRequest for the sub-agent.

    The sub-agent receives ONLY:
    - Its own goal as ``task_description``
    - Scoped inputs (document IDs, data objects)
    - Relevant extracted values from parent scratch pad
    - Skill hints for planner guidance
    - Budget + eval overrides via input_context

    It does NOT inherit the parent's full ``input_context``.
    """
    sub_context: dict[str, Any] = {
        'task_description': goal,
        'scoped_inputs': inputs or [],
        'is_sub_agent': True,
        'parent_task_id': parent_task.task_id,
    }

    if skill_hints:
        sub_context['skill_hints'] = skill_hints

    if budget_slice is not None:
        sub_context['budget_override'] = budget_slice.model_dump()

    if eval_criteria_override is not None:
        sub_context['eval_criteria_override'] = eval_criteria_override.model_dump()

    # Inject relevant parent scratch pad values as seed context
    if parent_scratch_pad is not None:
        ev = parent_scratch_pad.read_section('extracted_values')
        if ev:
            sub_context['parent_extracted_values'] = ev

    return TaskRequest(
        agent_task_id=parent_task.agent_task_id,
        auth_token=parent_task.auth_token,
        allowed_tools=parent_task.allowed_tools,
        input_context=sub_context,
        streaming=False,  # sub-agents don't stream to core-api
        mcp_tools=parent_task.mcp_tools,
    )


def promote_scratch_pad(
    sub_output: dict[str, Any],
    parent_scratch_pad: StructuredScratchPad,
    prefix: str,
) -> dict[str, str]:
    """Promote sub-agent scratch pad values to the parent's scratch pad.

    Reads the sub-agent's ``_scratch_pad_state`` from its output, prepends
    *prefix* to each extracted_values key, and appends them to the parent's
    ``extracted_values`` section.

    Returns the promoted key-value pairs.
    """
    promoted: dict[str, str] = {}
    sub_state = sub_output.get('_scratch_pad_state', {})
    if not sub_state:
        return promoted

    # Promote extracted values with prefix
    ev = sub_state.get('extracted_values', '')
    if ev:
        prefixed_lines: list[str] = []
        for line in ev.strip().split('\n'):
            stripped = line.strip()
            if not stripped:
                continue
            # Prefix each key: "total: $100" → "sub_1.total: $100"
            if ':' in stripped:
                key, _, val = stripped.partition(':')
                prefixed_key = f'{prefix}{key.strip()}'
                prefixed_lines.append(f'{prefixed_key}:{val}')
                promoted[prefixed_key] = val.strip()
            else:
                prefixed_lines.append(f'{prefix}{stripped}')
                promoted[f'{prefix}{stripped}'] = ''

        if prefixed_lines:
            parent_scratch_pad.append_section(
                'extracted_values',
                '\n'.join(prefixed_lines),
                round_num=0,
            )

    # Copy open questions
    oq = sub_state.get('open_questions', '')
    if oq:
        parent_scratch_pad.append_section(
            'open_questions',
            f'[from {prefix.rstrip(".")}] {oq}',
            round_num=0,
        )

    return promoted


# ---------------------------------------------------------------------------
# Single sub-agent spawn
# ---------------------------------------------------------------------------


def spawn_sub_agent(
    parent_task: TaskRequest,
    *,
    goal: str,
    inputs: list[Any] | None = None,
    skill_hints: list[str] | None = None,
    eval_metric_ids: list[str] | None = None,
    budget_slice: SubAgentBudgetSlice | None = None,
    parent_scratch_pad: StructuredScratchPad | None = None,
    parent_eval_criteria: PlanEvalCriteria | None = None,
) -> SubAgentResult:
    """Spawn a sub-agent with scoped context, budget slice, and scratch pad promotion.

    The sub-agent:
    - Gets only its task slice (no parent context bloat)
    - Runs its own plan → execute → evaluate lifecycle
    - Has a budget carved from the parent's remaining pool
    - Self-evaluates against sub-rubrics filtered from parent criteria
    - Promotes key findings back to the parent's scratch pad

    Parameters
    ----------
    parent_task:
        The originating TaskRequest (provides auth + tool constraints).
    goal:
        What this sub-agent needs to produce.
    inputs:
        Document IDs or data objects scoped to this sub-task.
    skill_hints:
        Skill paths to pre-load (e.g. ``["excel/excel"]``).
    eval_metric_ids:
        Parent metric IDs this sub-agent should evaluate against.
    budget_slice:
        Pre-computed budget slice. If None, sub-agent gets lifecycle defaults.
    parent_scratch_pad:
        Parent's scratch pad for value promotion on completion.
    parent_eval_criteria:
        Parent's full evaluation criteria (filtered by eval_metric_ids).
    """
    from app.services.agent.lifecycle import run_task

    # Derive sub-rubric if metric IDs provided
    eval_override: PlanEvalCriteria | None = None
    if eval_metric_ids and parent_eval_criteria:
        eval_override = derive_sub_rubric(parent_eval_criteria, eval_metric_ids)

    # Build scoped task request
    sub_task = prepare_scoped_context(
        parent_task,
        goal=goal,
        inputs=inputs,
        parent_scratch_pad=parent_scratch_pad,
        skill_hints=skill_hints,
        budget_slice=budget_slice,
        eval_criteria_override=eval_override,
    )

    logger.info(
        'Spawning sub-agent for parent=%s goal=%s budget=%s',
        parent_task.task_id,
        goal[:120],
        budget_slice.model_dump() if budget_slice else 'default',
    )

    result: TaskResult = run_task(sub_task)

    # Promote scratch pad values
    promoted: dict[str, str] = {}
    output_dict = result.output if isinstance(result.output, dict) else {}

    if parent_scratch_pad is not None and output_dict:
        promoted = promote_scratch_pad(
            output_dict,
            parent_scratch_pad,
            prefix='sub.',
        )

    # Determine evaluation status
    eval_passed: bool | None = None
    if result.status == TaskStatus.COMPLETED:
        eval_passed = True
    elif result.status == TaskStatus.FAILED_EVALUATION:
        eval_passed = False

    return SubAgentResult(
        goal=goal,
        success=result.status == TaskStatus.COMPLETED,
        output=result.output,
        error=result.error,
        promoted_values=promoted,
        evaluation_passed=eval_passed,
    )


# ---------------------------------------------------------------------------
# Parallel sub-agent spawn (fan-out / fan-in)
# ---------------------------------------------------------------------------


def spawn_sub_agents_parallel(
    parent_task: TaskRequest,
    *,
    specs: list[SubAgentSpec],
    parent_budget: ExecutionBudgetAllocation,
    parent_remaining_rounds: int,
    parent_scratch_pad: StructuredScratchPad | None = None,
    parent_eval_criteria: PlanEvalCriteria | None = None,
    max_concurrent: int = 3,
) -> list[SubAgentResult]:
    """Fan-out: spawn multiple sub-agents concurrently, collect results.

    Each sub-agent gets a budget slice computed from its ``budget_fraction``
    (or auto-split if 0). Results are collected with ``asyncio.gather``;
    failures are captured as failed SubAgentResults, not raised.

    Parameters
    ----------
    parent_task:
        The originating TaskRequest.
    specs:
        List of sub-agent specifications.
    parent_budget:
        Parent's full budget allocation (for slicing).
    parent_remaining_rounds:
        How many tool rounds the parent has left.
    parent_scratch_pad:
        Parent's scratch pad for value promotion.
    parent_eval_criteria:
        Parent's eval criteria for sub-rubric derivation.
    max_concurrent:
        Maximum number of sub-agents running simultaneously.
    """
    if not specs:
        return []

    num_agents = len(specs)

    # Compute budget slices
    budget_slices: list[SubAgentBudgetSlice] = []
    for spec in specs:
        fraction = (
            spec.budget_fraction if spec.budget_fraction > 0 else 1.0 / num_agents
        )
        budget_slices.append(
            slice_budget(
                parent_budget,
                fraction=fraction,
                remaining_rounds=parent_remaining_rounds,
            )
        )

    # Run concurrently
    async def _run_all() -> list[SubAgentResult]:
        sem = asyncio.Semaphore(max_concurrent)

        async def _run_one(
            idx: int,
            spec: SubAgentSpec,
            budget: SubAgentBudgetSlice,
        ) -> SubAgentResult:
            async with sem:
                try:
                    return await asyncio.to_thread(
                        spawn_sub_agent,
                        parent_task,
                        goal=spec.goal,
                        inputs=spec.inputs or None,
                        skill_hints=spec.skill_hints or None,
                        eval_metric_ids=spec.eval_metric_ids or None,
                        budget_slice=budget,
                        # Pass a copy-safe reference; promotion happens below
                        parent_scratch_pad=None,
                        parent_eval_criteria=parent_eval_criteria,
                    )
                except Exception as exc:
                    logger.exception('Sub-agent %d failed', idx)
                    return SubAgentResult(
                        goal=spec.goal,
                        success=False,
                        error=str(exc),
                    )

        tasks = [
            _run_one(i, spec, budget)
            for i, (spec, budget) in enumerate(zip(specs, budget_slices, strict=False))
        ]
        return list(await asyncio.gather(*tasks))

    # Execute the async fan-out
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    if loop is not None and loop.is_running():
        # Already inside an event loop (unlikely in normal flow).
        # Fall back to sequential execution.
        logger.warning('Event loop already running — executing sub-agents sequentially')
        results: list[SubAgentResult] = []
        for i, (spec, budget) in enumerate(zip(specs, budget_slices, strict=False)):
            try:
                r = spawn_sub_agent(
                    parent_task,
                    goal=spec.goal,
                    inputs=spec.inputs or None,
                    skill_hints=spec.skill_hints or None,
                    eval_metric_ids=spec.eval_metric_ids or None,
                    budget_slice=budget,
                    parent_scratch_pad=None,
                    parent_eval_criteria=parent_eval_criteria,
                )
            except Exception as exc:
                logger.exception('Sub-agent %d failed', i)
                r = SubAgentResult(goal=spec.goal, success=False, error=str(exc))
            results.append(r)
    else:
        results = asyncio.run(_run_all())

    # Post-hoc scratch pad promotion with indexed prefixes
    if parent_scratch_pad is not None:
        for i, r in enumerate(results):
            if r.success and isinstance(r.output, dict):
                promoted = promote_scratch_pad(
                    r.output,
                    parent_scratch_pad,
                    prefix=f'sub_{i + 1}.',
                )
                r.promoted_values = promoted

    return results
