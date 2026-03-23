from __future__ import annotations

import logging
import re
from collections import defaultdict
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.tools.mcp_client import MCP_TOOL_PREFIX
from shared.constants import ToolName
from shared.types import CallBudget, PlanStep, SkillConfig

logger = logging.getLogger(__name__)

# Matches compound names like "mcp_client (create_conversation)" or
# "download_file / mcp_client (get_document_ocr_download_url)"
_PAREN_SUFFIX = re.compile(r'\s*[\(/].*$')

_client = anthropic.Anthropic()
_PLAN_VALIDATION_MODEL = 'claude-haiku-4-5-20251001'

_VALIDATE_PLAN_TOOL: dict = {
    'name': 'validate_plan',
    'description': 'Validate whether the plan is coherent and complete.',
    'input_schema': {
        'type': 'object',
        'required': ['is_valid', 'reasoning'],
        'properties': {
            'is_valid': {
                'type': 'boolean',
                'description': 'Whether the plan is coherent and complete.',
            },
            'reasoning': {
                'type': 'string',
                'description': 'Explanation of the validation result.',
            },
            'issues': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Specific issues found, if any.',
            },
        },
    },
}


def _normalize_tool_name(raw: str) -> str:
    """Strip parenthetical or slash-delimited annotations from a tool name."""
    return _PAREN_SUFFIX.sub('', raw).strip()


def _is_allowed_tool(name: str, available_tools: list[str]) -> bool:
    """Check if *name* is in *available_tools*, treating ``mcp_``-prefixed
    names as allowed when ``mcp_client`` is in the available set."""
    if name in available_tools:
        return True
    # Accept any mcp_-prefixed tool when MCP is allowed
    if name.startswith(MCP_TOOL_PREFIX) and ToolName.MCP_CLIENT in available_tools:
        return True
    return False


def _llm_coherence_check(
    steps: list[PlanStep],
    tracer: AgentTracer | None,
    call_budget: CallBudget | None,
) -> list[str]:
    """
    LLM-based plan coherence validation.

    Checks whether the plan has proper phases (analysis, drafting, structured
    output) in a logical order.  Falls back to string matching if the LLM
    call fails.
    """
    plan_text = '\n'.join(
        f'  {s.step_number}. [{s.tool or "no tool"}] {s.description} '
        f'(depends_on: {s.depends_on or "none"})'
        for s in steps
    )
    system = (
        'You are a plan validator for a task execution agent. '
        'Check whether the plan is coherent and complete:\n'
        '1. Does it have an analysis/research phase?\n'
        '2. Does it have a drafting/composition phase (if applicable)?\n'
        '3. Does the final step produce structured JSON output?\n'
        '4. Are the steps in a logical order?\n'
        '5. Does every analysis step that cites legal authority or uses '
        'entity-specific data have a dependency on a prior research or '
        'retrieval step?\n'
        'Use the validate_plan tool to respond.'
    )
    messages: list[dict[str, Any]] = [
        {'role': 'user', 'content': f'Plan to validate:\n{plan_text}'},
    ]

    try:
        response = _client.messages.create(
            model=_PLAN_VALIDATION_MODEL,
            max_tokens=512,
            system=system,
            tools=[_VALIDATE_PLAN_TOOL],
            tool_choice={'type': 'any'},
            messages=messages,
        )

        if call_budget is not None:
            call_budget.consume()

        if tracer is not None:
            tracer.llm_call(
                model=_PLAN_VALIDATION_MODEL,
                prompt=messages,
                response=[b.model_dump() for b in response.content],
                name='plan-validation-llm',
            )

        errors: list[str] = []
        for block in response.content:
            if block.type == 'tool_use' and block.name == 'validate_plan':
                if not block.input.get('is_valid', True):
                    issues = block.input.get('issues', [])
                    reasoning = block.input.get('reasoning', '')
                    if issues:
                        errors.extend(issues)
                    else:
                        errors.append(f'Plan validation failed: {reasoning}')
                break
    except Exception:
        logger.exception('LLM plan validation failed — falling back to string check')
        # Fallback to the old string-matching heuristic
        final_step = steps[-1]
        desc_lower = final_step.description.lower()
        if (
            'json' not in desc_lower
            and 'output' not in desc_lower
            and 'result' not in desc_lower
        ):
            return ['Final step does not appear to produce the required JSON output']
        return []
    else:
        return errors


def _validate_dag(steps: list[PlanStep]) -> list[str]:
    """Validate the dependency graph encoded via ``depends_on`` fields.

    Checks:
    1. Every ``depends_on`` reference points to an existing step_number.
    2. No step depends on a step with a higher or equal step_number (forward-only).
    3. The graph is acyclic (topological sort must succeed).
    """
    errors: list[str] = []
    step_numbers = {s.step_number for s in steps}

    for step in steps:
        for dep in step.depends_on:
            if dep not in step_numbers:
                errors.append(
                    f'Step {step.step_number} depends_on non-existent step {dep}'
                )
            elif dep >= step.step_number:
                errors.append(
                    f'Step {step.step_number} depends_on step {dep} '
                    f'which is not before it (forward-only dependencies required)'
                )

    if errors:
        return errors

    # Cycle detection via topological sort (Kahn's algorithm)
    in_degree: dict[int, int] = defaultdict(int)
    children: dict[int, list[int]] = defaultdict(list)
    for s in steps:
        in_degree.setdefault(s.step_number, 0)
        for dep in s.depends_on:
            children[dep].append(s.step_number)
            in_degree[s.step_number] += 1

    queue = [sn for sn in step_numbers if in_degree[sn] == 0]
    visited = 0
    while queue:
        node = queue.pop(0)
        visited += 1
        for child in children.get(node, []):
            in_degree[child] -= 1
            if in_degree[child] == 0:
                queue.append(child)

    if visited < len(steps):
        errors.append('Dependency graph contains a cycle')

    return errors


def validate_plan(
    steps: list[PlanStep],
    available_tools: list[str],
    skill: SkillConfig,
    tracer: AgentTracer | None = None,
    call_budget: CallBudget | None = None,
) -> list[str]:
    """
    Structural + DAG + LLM coherence checks on a plan before execution.

    Returns a list of error strings.  An empty list means the plan is valid.
    """
    errors: list[str] = []

    if not steps:
        errors.append('Plan has no steps')
        return errors

    # Every referenced tool must exist in the allowed set.
    for step in steps:
        if step.tool:
            normalized = _normalize_tool_name(step.tool)
            if _is_allowed_tool(normalized, available_tools):
                step.tool = normalized
            elif not _is_allowed_tool(step.tool, available_tools):
                errors.append(
                    f'Step {step.step_number} references unknown tool {step.tool!r}'
                )

    # Plan should not exceed max_steps
    if len(steps) > skill.max_steps:
        errors.append(f'Plan has {len(steps)} steps but max is {skill.max_steps}')

    # No duplicate consecutive steps (common failure mode)
    for i in range(1, len(steps)):
        if steps[i].description == steps[i - 1].description:
            errors.append(f'Steps {i} and {i + 1} are identical')

    # Dependency graph validation
    errors.extend(_validate_dag(steps))

    # If structural checks already failed, skip the LLM call
    if errors:
        return errors

    # LLM coherence check (replaces brittle string matching for final step)
    errors.extend(_llm_coherence_check(steps, tracer, call_budget))

    return errors
