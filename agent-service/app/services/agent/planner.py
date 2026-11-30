"""Planning step — produces a full PlanOutput with classification, budget,
skill load order, evaluation criteria, and replanning triggers.

The planner is now the single source of truth for all execution parameters.
It subsumes the former task_classifier and metrics_generator.
"""

from __future__ import annotations

import logging
from typing import Any

from app.core.constants import TruncationLimit
from app.schemas.types import (
    CallBudget,
    ExecutionBudgetAllocation,
    HardMetric,
    PlanEvalCriteria,
    PlanOutput,
    PriorRunContext,
    ReplanTrigger,
    SkillConfig,
    SoftMetric,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.context_assembler import format_resource_ids
from app.services.agent.llm_utils import (
    extract_tool_call,
    system_with_cache,
    traced_llm_call,
    truncate_text,
)
from app.services.agent.observability import AgentTracer
from app.services.agent.prompt_loader import load_prompt
from app.services.agent.skill_config import clamp_budget

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Tool schema — expanded plan output
# ---------------------------------------------------------------------------

_PLAN_TOOL: dict = {
    'name': 'create_plan',
    'description': (
        'Create a comprehensive execution plan including task classification, '
        'budget allocation, skill selection, evaluation criteria, and '
        'replanning triggers.'
    ),
    'input_schema': {
        'type': 'object',
        'required': [
            'task_type',
            'complexity',
            'classification_reasoning',
            'plan',
            'skill_load_order',
            'budget',
            'eval_criteria',
        ],
        'properties': {
            'task_type': {
                'type': 'string',
                'enum': [
                    'research',
                    'retrieval',
                    'automation',
                    'combined',
                    'undefined',
                ],
                'description': 'High-level category of the task.',
            },
            'complexity': {
                'type': 'string',
                'enum': ['easy', 'medium', 'hard', 'complex'],
                'description': (
                    'Classify by QUERY NATURE, not predicted step count. '
                    'easy: single-fact lookup with one unambiguous answer '
                    '(EIN, entity name, address, filing date, single dollar amount). '
                    'medium: bounded multi-fact or cross-reference task '
                    '(compare two returns, summarize a schedule, list all entities). '
                    'hard: multi-source analysis requiring calculations or synthesis '
                    '(trace a deduction across workpapers, reconcile discrepancies). '
                    'complex: open-ended research spanning many documents or external sources.'
                ),
            },
            'classification_reasoning': {
                'type': 'string',
                'description': 'One-sentence justification for type and complexity choices.',
            },
            'unsolvable': {
                'type': 'boolean',
                'default': False,
                'description': (
                    'Set to true if the task cannot be solved with the available '
                    'skills and tools. Include explanation in unsolvable_reason.'
                ),
            },
            'unsolvable_reason': {
                'type': 'string',
                'default': '',
                'description': 'Explanation of why the task is unsolvable.',
            },
            'plan': {
                'type': 'string',
                'description': (
                    'Free-form execution strategy. Reference specific skills by '
                    'name (e.g. "excel/excel", "tax/document_retrieval") and '
                    'specify explicit load order to prevent conflicts. Describe '
                    'what to do, what tools to use, and in what order.'
                ),
            },
            'skill_load_order': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Skill names to load in order, e.g. ["excel/excel", '
                    '"tax/document_retrieval"]. Order matters — if two skills '
                    'could conflict, load the more specific one last.'
                ),
            },
            'budget': {
                'type': 'object',
                'required': [
                    'max_tool_rounds',
                    'max_mcp_calls',
                    'max_llm_calls',
                    'timeout_seconds',
                    'cheap_call_budget',
                    'expensive_call_budget',
                ],
                'properties': {
                    'max_tool_rounds': {
                        'type': 'integer',
                        'description': 'Maximum number of tool call rounds.',
                    },
                    'max_mcp_calls': {
                        'type': 'integer',
                        'description': 'Maximum number of MCP tool calls.',
                    },
                    'max_llm_calls': {
                        'type': 'integer',
                        'description': 'Maximum total LLM calls (plan + execute + evaluate).',
                    },
                    'timeout_seconds': {
                        'type': 'integer',
                        'description': 'Wall-clock execution timeout.',
                    },
                    'cheap_call_budget': {
                        'type': 'integer',
                        'description': (
                            'Budget for lightweight tool calls (MCP reads, file '
                            'access, simple lookups). These are cheap and fast.'
                        ),
                    },
                    'expensive_call_budget': {
                        'type': 'integer',
                        'description': (
                            'Budget for expensive synthesis/reasoning LLM calls. '
                            'These are slow and costly.'
                        ),
                    },
                    'min_retrieve_calls': {
                        'type': 'integer',
                        'default': 0,
                        'description': (
                            'Minimum retrieval calls before output is accepted. '
                            'easy=0, medium=1, hard=2, complex=3. Agent can '
                            'override with justification if retrieval is unnecessary.'
                        ),
                    },
                },
            },
            'eval_criteria': {
                'type': 'object',
                'required': ['task_summary'],
                'properties': {
                    'task_summary': {
                        'type': 'string',
                        'description': 'One-sentence description of what a correct output looks like.',
                    },
                    'hard_metrics': {
                        'type': 'array',
                        'description': (
                            'Programmatic checks (no LLM call needed). Types: '
                            'math_check, form_completeness, cross_reference.'
                        ),
                        'items': {
                            'type': 'object',
                            'required': ['metric_id', 'metric_type', 'description'],
                            'properties': {
                                'metric_id': {'type': 'string'},
                                'metric_type': {
                                    'type': 'string',
                                    'enum': [
                                        'math_check',
                                        'cross_reference',
                                        'citation_integrity',
                                        'restatement_ratio',
                                        'filler_density',
                                        'enclosure_consistency',
                                    ],
                                },
                                'description': {'type': 'string'},
                                'check_params': {
                                    'type': 'object',
                                    'default': {},
                                    'description': (
                                        'Parameters for the check. For math_check: '
                                        'total_field, subtotal_fields, tolerance.'
                                    ),
                                },
                            },
                        },
                    },
                    'soft_metrics': {
                        'type': 'array',
                        'description': (
                            'LLM-evaluated quality criteria: reasoning coherence, '
                            'regulatory interpretation, completeness of analysis.'
                        ),
                        'items': {
                            'type': 'object',
                            'required': [
                                'metric_id',
                                'description',
                                'check_instruction',
                            ],
                            'properties': {
                                'metric_id': {'type': 'string'},
                                'description': {'type': 'string'},
                                'check_instruction': {
                                    'type': 'string',
                                    'description': 'Precise instruction for the LLM evaluator.',
                                },
                                'severity': {
                                    'type': 'string',
                                    'enum': ['required', 'advisory'],
                                    'default': 'required',
                                },
                                'breakable_with_reasoning': {
                                    'type': 'boolean',
                                    'default': True,
                                },
                            },
                        },
                    },
                },
            },
            'replan_triggers': {
                'type': 'array',
                'description': (
                    'Conditions that should cause the executor to break back to '
                    'planning mid-execution. NOT a retry — just a course correction.'
                ),
                'items': {
                    'type': 'object',
                    'required': ['trigger_id', 'condition'],
                    'properties': {
                        'trigger_id': {'type': 'string'},
                        'condition': {
                            'type': 'string',
                            'description': 'Natural language condition for triggering.',
                        },
                        'max_fires': {
                            'type': 'integer',
                            'default': 1,
                        },
                    },
                },
                'default': [],
            },
            'progress_definition': {
                'type': 'string',
                'default': '',
                'description': (
                    'How to measure progress for this specific task type. '
                    'Used by the executor to detect stagnation.'
                ),
            },
            'checkpoint_interval': {
                'type': 'integer',
                'default': 0,
                'description': (
                    'Rounds between mid-execution quality checkpoints (Haiku). '
                    '0 = disabled. Recommended: hard = 10, complex = 8.'
                ),
            },
            'initial_information_needs': {
                'type': 'array',
                'items': {'type': 'string'},
                'default': [],
                'description': (
                    'Key pieces of information the agent must find to answer '
                    'the task. Each entry becomes a tracked information need '
                    'that must be resolved or explicitly marked as '
                    'searched_not_found before output submission. '
                    'easy: 1 need, medium: 2-3, hard/complex: 3-5.'
                ),
            },
        },
    },
}


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def plan(
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    parent_span: Any = None,
    prior_run_context: PriorRunContext | None = None,
    scratch_pad: StructuredScratchPad | None = None,
) -> PlanOutput:
    """Call the LLM to produce a full plan with classification, budget,
    skill ordering, eval criteria, and replan triggers.

    Returns a ``PlanOutput`` — the single source of truth for execution.
    """
    is_replan = prior_run_context is not None
    phase = 'replan' if is_replan else 'plan'
    model = skill.resolve_model(phase)

    # Build system prompt
    system = (
        f'{skill.instructions}\n\n'
        f'Allowed tools: {skill.allowed_tools}.\n' + load_prompt('planner')
    )

    # Inject skip-discovery directive when document IDs were provided
    has_document_ids = bool(task.input_context.get('document_ids'))
    if has_document_ids:
        system += (
            '\n\n## CRITICAL — Document IDs provided: use DIRECT ACCESS only\n\n'
            'The task input includes explicit document IDs. Use direct access '
            '(get OCR/download URL → download_file → parse) instead of search. '
            'Search is ONLY for finding unknown documents.'
        )

    # Inject MCP tool catalog
    if mcp_tools:
        from app.services.agent.tools.mcp_client import MCP_TOOL_PREFIX

        tool_lines = []
        for t in mcp_tools:
            name = t.get('name', '')
            if not name:
                continue
            desc = t.get('description', '')
            prefixed = f'{MCP_TOOL_PREFIX}{name}'
            tool_lines.append(f'  - {prefixed}: {desc}' if desc else f'  - {prefixed}')
        system += (
            '\n\n## Available MCP tools\n'
            'The following tools are available (call them directly by name):\n'
            + '\n'.join(tool_lines)
        )

    # Build user message — pop conversation_history before dumping context
    # so it doesn't appear in the raw "Input context:" line.
    conv_history = task.input_context.pop('conversation_history', None)

    parts: list[str] = [
        f'Task description: {task.task_description}',
        f'Input context: {task.input_context}',
    ]

    if conv_history:
        history_lines = ['## Prior Conversation\n']
        for turn in conv_history:
            history_lines.append(
                f'User: {turn["prompt"]}\nAssistant: {turn["response"]}'
            )
        parts.append('\n\n'.join(history_lines))
        # Restore so executor can also use it
        task.input_context['conversation_history'] = conv_history

    resource_id_text = format_resource_ids(task.input_context)
    if resource_id_text:
        parts.append(resource_id_text)

    # Inject prior run context for re-plans
    if prior_run_context is not None:
        _inject_prior_context(parts, prior_run_context)

    # Inject current scratch pad state
    if scratch_pad is not None:
        sp_summary = scratch_pad.to_summary()
        if sp_summary and sp_summary != '(scratch pad is empty)':
            parts.append(
                '\n## Scratch pad notes\n\n'
                'Working notes from prior attempts:\n\n' + sp_summary
            )

    user_content = '\n\n'.join(parts)
    messages = [{'role': 'user', 'content': user_content}]

    max_tokens = 4096 if is_replan else 2048

    response = traced_llm_call(
        model=model,
        max_tokens=max_tokens,
        messages=messages,
        system=system_with_cache(system),
        tools=[_PLAN_TOOL],
        tool_choice={'type': 'tool', 'name': 'create_plan'},
        call_budget=call_budget,
        tracer=tracer,
        trace_name='planning' if not is_replan else 're-planning',
        parent_span=parent_span,
    )

    # Parse the tool call output
    tool_input = extract_tool_call(response, 'create_plan')
    if tool_input is not None:
        return _parse_plan_output(task.task_id, tool_input)

    # Fallback: if no tool call, return a minimal plan
    logger.warning('Planner did not call create_plan — returning minimal plan')
    return _fallback_plan(task.task_id)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _inject_prior_context(parts: list[str], ctx: PriorRunContext) -> None:
    """Inject prior run context into the user message parts."""
    parts.append(
        '\n--- REVISION REQUIRED ---\n'
        'A previous execution attempt did not meet the requirements.\n'
    )

    if ctx.failure_mode:
        parts.append(
            f'Failure classification: {ctx.failure_mode.mode}\n'
            f'Failure reasoning: {ctx.failure_mode.reasoning}'
        )
        if ctx.failure_mode.specific_failures:
            parts.append(
                'Specific failures:\n'
                + '\n'.join(f'  - {f}' for f in ctx.failure_mode.specific_failures)
            )

    if ctx.failure_reasons:
        parts.append(
            'Issues to address:\n' + '\n'.join(f'  - {r}' for r in ctx.failure_reasons)
        )

    if ctx.previous_messages_summary:
        parts.append(
            '\n## Execution summary from previous attempt\n\n'
            + ctx.previous_messages_summary
        )

    if ctx.scratch_pad_state:
        parts.append(
            '\n## Scratch pad state from previous attempt\n\n'
            + '\n'.join(f'### {k}\n{v}' for k, v in ctx.scratch_pad_state.items() if v)
        )

    if ctx.previous_output is not None:
        output_str = truncate_text(
            str(ctx.previous_output), max_chars=TruncationLimit.PREVIOUS_OUTPUT
        )
        parts.append(f'\nPrevious output (informational):\n{output_str}')

    parts.append(
        '\nCreate a revised strategy that addresses the issues above. '
        'Reassess complexity and budget based on what the previous run learned. '
        'You may reuse successful parts of the previous approach.'
    )


def _parse_plan_output(task_id: str, tool_input: dict[str, Any]) -> PlanOutput:
    """Parse the LLM's create_plan tool call into a PlanOutput."""
    # Parse budget
    budget_data = tool_input.get('budget', {})
    budget = ExecutionBudgetAllocation(
        max_tool_rounds=budget_data.get('max_tool_rounds', 30),
        max_mcp_calls=budget_data.get('max_mcp_calls', 30),
        max_llm_calls=budget_data.get('max_llm_calls', 60),
        timeout_seconds=budget_data.get('timeout_seconds', 600),
        cheap_call_budget=budget_data.get('cheap_call_budget', 40),
        expensive_call_budget=budget_data.get('expensive_call_budget', 20),
        min_retrieve_calls=budget_data.get('min_retrieve_calls', 0),
    )

    # Clamp to safety caps using the planner's own complexity classification
    complexity = tool_input.get('complexity', 'medium')
    budget = clamp_budget(budget, complexity=complexity)

    # Parse eval criteria
    eval_data = tool_input.get('eval_criteria', {})
    hard_metrics = [HardMetric(**hm) for hm in eval_data.get('hard_metrics', [])]
    soft_metrics = [SoftMetric(**sm) for sm in eval_data.get('soft_metrics', [])]

    # Strip any form_completeness metrics the planner may still generate —
    # output schema validation is now a hardcoded baseline in the evaluator.
    hard_metrics = [hm for hm in hard_metrics if hm.metric_type != 'form_completeness']

    eval_criteria = PlanEvalCriteria(
        task_summary=eval_data.get('task_summary', ''),
        hard_metrics=hard_metrics,
        soft_metrics=soft_metrics,
    )

    # Parse replan triggers
    replan_triggers = [
        ReplanTrigger(**rt) for rt in tool_input.get('replan_triggers', [])
    ]

    return PlanOutput(
        task_id=task_id,
        task_type=tool_input.get('task_type', 'combined'),
        complexity=tool_input.get('complexity', 'medium'),
        classification_reasoning=tool_input.get('classification_reasoning', ''),
        plan_text=tool_input.get('plan', ''),
        skill_load_order=tool_input.get('skill_load_order', []),
        budget=budget,
        eval_criteria=eval_criteria,
        replan_triggers=replan_triggers,
        progress_definition=tool_input.get('progress_definition', ''),
        checkpoint_interval=tool_input.get('checkpoint_interval', 0),
        initial_information_needs=tool_input.get('initial_information_needs', []),
        unsolvable=tool_input.get('unsolvable', False),
        unsolvable_reason=tool_input.get('unsolvable_reason', ''),
    )


def _fallback_plan(task_id: str) -> PlanOutput:
    """Return a minimal plan for when the LLM fails to call the tool."""
    return PlanOutput(
        task_id=task_id,
        task_type='combined',
        complexity='medium',
        classification_reasoning='Fallback — planner did not produce structured output',
        plan_text=(
            'Analyze the task, use available tools to gather information, '
            'and produce the required output as a JSON object.'
        ),
        budget=ExecutionBudgetAllocation(
            max_tool_rounds=30,
            max_mcp_calls=30,
            max_llm_calls=60,
            timeout_seconds=600,
            cheap_call_budget=40,
            expensive_call_budget=20,
        ),
        eval_criteria=PlanEvalCriteria(
            task_summary='Produce a complete and accurate output.',
        ),
    )
