from __future__ import annotations

from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.prompt_loader import load_prompt
from shared.types import (
    AgentPlan,
    CallBudget,
    EvidenceLedger,
    ScratchPad,
    SelfEvaluation,
    SkillConfig,
    TaskRequest,
)

_client = anthropic.Anthropic()

# Tool schema — free-form plan

_PLAN_TOOL: dict = {
    'name': 'create_plan',
    'description': (
        'Create a free-form execution strategy for the task. '
        'Describe the approach, what tools to use, what information '
        'to gather, and how to produce the final output.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['plan'],
        'properties': {
            'plan': {
                'type': 'string',
                'description': (
                    'A concise execution strategy. Describe what to do, '
                    'what tools to use, and in what order. Write as coherent '
                    'prose or bullet points — not numbered steps.'
                ),
            }
        },
    },
}


def _format_resource_ids(input_context: dict) -> str:
    """Render available resource IDs into a text block for the planner."""
    parts: list[str] = []
    for key in ('document_ids', 'task_ids', 'project_ids'):
        ids = input_context.get(key, [])
        if ids:
            label = key.replace('_', ' ').title()
            parts.append(f'{label}: {", ".join(ids)}')
    if not parts:
        return ''
    return (
        '## Context resources to resolve\n\n'
        'The following resource IDs are provided with this task. You must '
        'resolve them using the appropriate MCP tools during execution to '
        'access their content.\n\n' + '\n'.join(parts)
    )


def plan(  # noqa: PLR0915
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    parent_span: Any = None,
    prior_evaluation: SelfEvaluation | None = None,
    prior_output: Any = None,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    downloaded_files: list[dict] | None = None,
    step_execution_summary: list[dict] | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    scratch_pad: ScratchPad | None = None,
) -> AgentPlan:
    """
    Call the LLM to produce a free-form execution strategy for *task*.

    Returns an AgentPlan with a plan_text field containing the strategy.
    """
    # Resolve model and token budgets from skill config
    is_replan = prior_evaluation is not None
    phase = 'replan' if is_replan else 'plan'
    model = skill.resolve_model(phase)

    fm = skill.frontmatter
    plan_max_tokens = fm.planner.plan_max_tokens
    replan_max_tokens = fm.planner.replan_max_tokens
    max_prior_output_len = fm.planner.prior_output_truncation

    system = (
        f'{skill.instructions}\n\n'
        f'Allowed tools: {skill.allowed_tools}.\n' + load_prompt('planner')
    )

    # Inject skip-discovery directive when document IDs were provided
    has_document_ids = bool(task.input_context.get('document_ids'))
    if has_document_ids:
        system += (
            '\n\n## CRITICAL — Document IDs provided: use DIRECT ACCESS only\n\n'
            'The task input includes explicit document IDs. This means the '
            'documents are already identified — there is NO discovery problem.\n\n'
            '**Mandatory path:** get OCR/download URL → download_file → '
            'parse with file tools → extract answer.\n\n'
            '**NEVER use search (create_conversation) for documents whose IDs '
            'are already known.** Search is for finding unknown '
            'documents. Using it on known document IDs wastes budget and '
            'returns inferior results compared to direct file access.\n\n'
            'create_conversation is ONLY permitted for locating documents '
            'whose IDs are NOT in the input context.'
        )
    # Inject MCP tool catalog so the planner can reference real tool names
    if mcp_tools:
        from agent_runtime.tools.mcp_client import MCP_TOOL_PREFIX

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
            'The following tools are available as first-class tools '
            '(call them directly by name):\n' + '\n'.join(tool_lines)
        )

    # Build user message with context and optional re-plan feedback
    parts: list[str] = [
        f'Task description: {task.input_context.get("task_description", "")}',
        f'Input context: {task.input_context}',
    ]

    # Inject resource IDs so the planner knows what context is available
    resource_id_text = _format_resource_ids(task.input_context)
    if resource_id_text:
        parts.append(resource_id_text)

    # Inject re-plan feedback
    if prior_evaluation is not None:
        parts.append(
            '\n--- REVISION REQUIRED ---\n'
            'A previous execution attempt did not meet the requirements.\n'
            f'Evaluation score: {prior_evaluation.score}/10\n'
            f'Feedback: {prior_evaluation.feedback}\n'
            f'Issues to address:\n'
            + '\n'.join(f'  - {issue}' for issue in prior_evaluation.issues)
        )

        # Include per-rule results so the planner knows exactly which rules
        # failed and why — enables targeted revision instead of blind retry.
        if prior_evaluation.rule_results:
            failed_rules = [
                rr
                for rr in prior_evaluation.rule_results
                if not rr.passed and not rr.agent_bypass_accepted
            ]
            if failed_rules:
                parts.append(
                    '\n## Failed evaluation rules (address these specifically)\n'
                    + '\n'.join(
                        f'  - [{rr.rule_id}] {rr.reasoning}' for rr in failed_rules
                    )
                )

        if prior_evaluation.step_feedback:
            parts.append(
                '\nExecution details:\n'
                + '\n'.join(
                    f'  - {detail}' for detail in prior_evaluation.step_feedback
                )
            )

        if downloaded_files:
            parts.append(
                '\n## Already-downloaded files (cached — do NOT re-download or re-discover)\n\n'
                'These files are already on the local filesystem. Use them directly '
                'with file tools (file_*_read, etc.):\n'
                + '\n'.join(
                    f'  - {f["document_id"]}: {f["path"]} '
                    f'({f["filename"]}, {f["size_bytes"]:,} bytes)'
                    for f in downloaded_files
                )
                + '\n\nStart from programmatic inspection of these files.'
            )

        if step_execution_summary:
            import json

            parts.append(
                '\n## Execution summary from previous attempt\n\n'
                f'{json.dumps(step_execution_summary, indent=2)}\n\n'
                'Use this to understand what produced useful data '
                'and what needs a different approach.'
            )

        if evidence_ledger is not None and (
            evidence_ledger.entries or evidence_ledger.gaps
        ):
            parts.append(
                '\n## Evidence already collected — AUTHORITATIVE RECORD\n\n'
                'These findings and gaps were recorded by the agent across all '
                'previous attempts and represent the ground truth of what was '
                'found. Do NOT re-extract values that are already recorded with '
                'high confidence. Focus the revised strategy on filling the gaps '
                'and addressing the failed evaluation rules.\n\n'
                'NOTE: The "Previous output" section below is a truncated '
                'snapshot and may be incomplete. This evidence ledger is the '
                'authoritative record — prefer it over the prior output when '
                'they conflict.\n\n' + evidence_ledger.to_compact_summary()
            )

        if scratch_pad is not None and scratch_pad.content:
            parts.append(
                '\n## Agent scratch pad notes\n\n'
                'Working notes from previous attempts:\n\n' + scratch_pad.content
            )

        if prior_output is not None:
            output_str = str(prior_output)
            if len(output_str) > max_prior_output_len:
                output_str = (
                    output_str[:max_prior_output_len]
                    + '\n... [truncated — see evidence ledger above for complete findings]'
                )
            parts.append(
                f'\nPrevious output (informational — may be truncated):\n{output_str}'
            )
        parts.append(
            '\nCreate a revised strategy that addresses the issues above. '
            'You may reuse successful parts of the previous approach.'
        )

    user_content = '\n\n'.join(parts)
    messages = [{'role': 'user', 'content': user_content}]

    response = _client.messages.create(
        model=model,
        max_tokens=replan_max_tokens if is_replan else plan_max_tokens,
        system=[
            {'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}
        ],
        tools=[_PLAN_TOOL],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    # Track LLM call in budget
    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name='planning-llm' if not is_replan else 're-planning-llm',
        parent=parent_span,
        usage=response.usage,
    )

    plan_text = ''
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'create_plan':
            plan_text = block.input.get('plan', '')
            break

    return AgentPlan(task_id=task.task_id, plan_text=plan_text)
