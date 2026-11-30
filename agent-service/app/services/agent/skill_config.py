"""Complexity-driven budget caps and planner budget clamping.

The planner now produces its own budget allocation per-task.  This module
provides ``BUDGET_CAPS`` as a safety ceiling and ``clamp_budget()`` to
ensure the planner doesn't allocate absurd budgets.
"""

from __future__ import annotations

from app.schemas.types import ExecutionBudgetAllocation, TaskComplexity

# ---------------------------------------------------------------------------
# Budget caps — maximum allowable values per complexity tier
# ---------------------------------------------------------------------------
# The planner is free to allocate less, but never more than these ceilings.

BUDGET_CAPS: dict[TaskComplexity, dict[str, int]] = {
    'easy': {
        'max_llm_calls': 25,
        'max_tool_rounds': 15,
        'timeout_seconds': 300,
        'max_mcp_calls': 15,
    },
    'medium': {
        'max_llm_calls': 60,
        'max_tool_rounds': 30,
        'timeout_seconds': 600,
        'max_mcp_calls': 30,
    },
    'hard': {
        'max_llm_calls': 120,
        'max_tool_rounds': 50,
        'timeout_seconds': 900,
        'max_mcp_calls': 50,
    },
    'complex': {
        'max_llm_calls': 250,
        'max_tool_rounds': 80,
        'timeout_seconds': 1_500,
        'max_mcp_calls': 80,
    },
}

# Absolute maximum — no task can exceed these regardless of complexity
_ABSOLUTE_CAPS = {
    'max_llm_calls': 300,
    'max_tool_rounds': 100,
    'timeout_seconds': 1_800,
    'max_mcp_calls': 100,
    'context_budget_chars': 400_000,
    'tool_result_limit': 300_000,
    'execute_max_tokens': 32_000,
    'cheap_call_budget': 200,
    'expensive_call_budget': 100,
}


def clamp_budget(
    allocation: ExecutionBudgetAllocation,
    complexity: TaskComplexity = 'complex',
) -> ExecutionBudgetAllocation:
    """Clamp a planner-generated budget to safety caps.

    Uses the complexity-tier cap where available, falls back to absolute caps.
    """
    tier = BUDGET_CAPS.get(complexity, BUDGET_CAPS['complex'])

    return ExecutionBudgetAllocation(
        max_tool_rounds=min(
            allocation.max_tool_rounds,
            tier.get('max_tool_rounds', _ABSOLUTE_CAPS['max_tool_rounds']),
        ),
        max_mcp_calls=min(
            allocation.max_mcp_calls,
            tier.get('max_mcp_calls', _ABSOLUTE_CAPS['max_mcp_calls']),
        ),
        max_llm_calls=min(
            allocation.max_llm_calls,
            tier.get('max_llm_calls', _ABSOLUTE_CAPS['max_llm_calls']),
        ),
        timeout_seconds=min(
            allocation.timeout_seconds,
            tier.get('timeout_seconds', _ABSOLUTE_CAPS['timeout_seconds']),
        ),
        context_budget_chars=min(
            allocation.context_budget_chars,
            _ABSOLUTE_CAPS['context_budget_chars'],
        ),
        tool_result_limit=min(
            allocation.tool_result_limit,
            _ABSOLUTE_CAPS['tool_result_limit'],
        ),
        execute_max_tokens=min(
            allocation.execute_max_tokens,
            _ABSOLUTE_CAPS['execute_max_tokens'],
        ),
        cheap_call_budget=min(
            allocation.cheap_call_budget,
            _ABSOLUTE_CAPS['cheap_call_budget'],
        ),
        expensive_call_budget=min(
            allocation.expensive_call_budget,
            _ABSOLUTE_CAPS['expensive_call_budget'],
        ),
    )
