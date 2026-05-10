from __future__ import annotations

import logging
from typing import Any

from app.schemas.types import FactsStore, PlanOutput, StructuredScratchPad

from .constants import (
    _MAX_SUFFICIENCY_BOUNCES,
    _MIN_RESOLVED_FOR_SINGLE_SOURCE_WARN,
    _PERSISTENT_ERROR_PATTERNS,
    _PLACEHOLDER_PATTERNS,
    _STALE_NEEDS_BUDGET_FRACTION,
    _TRANSIENT_ERROR_PATTERNS,
)
from .information_needs import InformationNeedsRegistry

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Error classification for circuit breaker
# ---------------------------------------------------------------------------


def _classify_error(error_msg: str) -> str:
    """Classify an error as transient, persistent, or unknown.

    Transient errors (timeouts, rate limits) do NOT count toward the
    circuit breaker.  Persistent errors (auth, not found) do.
    Unknown errors are treated conservatively (counted).
    """
    lower = error_msg.lower()
    for pattern in _TRANSIENT_ERROR_PATTERNS:
        if pattern in lower:
            return 'transient'
    for pattern in _PERSISTENT_ERROR_PATTERNS:
        if pattern in lower:
            return 'persistent'
    return 'unknown'


# ---------------------------------------------------------------------------
# Async tool pair discovery
# ---------------------------------------------------------------------------


def _build_async_pairs(
    mcp_tools: list[dict] | None,
) -> tuple[dict[str, str], set[str]]:
    """Discover async create/get tool pairs from MCP schemas by naming convention.

    Returns ``(get_to_create, create_names)`` where *get_to_create* maps each
    ``get_<X>`` tool name to its ``create_<X>`` counterpart and *create_names*
    is the set of create tool names (for tracking creation IDs).
    """
    if not mcp_tools:
        return {}, set()
    names = {t.get('name', '') for t in mcp_tools}
    get_to_create: dict[str, str] = {}
    for name in names:
        if name.startswith('create_'):
            get_name = 'get_' + name[len('create_') :]
            if get_name in names:
                get_to_create[get_name] = name
    return get_to_create, set(get_to_create.values())


# ---------------------------------------------------------------------------
# Async ID extraction
# ---------------------------------------------------------------------------


def _extract_async_id(inputs: dict) -> str | None:
    """Extract the async resource ID from a get/poll tool call's inputs."""
    for key in ('conversation_id', 'conversationId', 'task_id', 'taskId', 'id'):
        val = inputs.get(key)
        if val:
            return str(val)
    return None


# ---------------------------------------------------------------------------
# Sufficiency gate — prevent premature output
# ---------------------------------------------------------------------------


def _check_sufficiency(
    facts: FactsStore,
    _plan: PlanOutput,
    final_output: Any,
    bounces: int,
) -> str | None:
    """Deterministic sufficiency gate. No LLM call.

    Returns a nudge message if the output is insufficient, None if OK.
    """
    if bounces >= _MAX_SUFFICIENCY_BOUNCES:
        return None  # allow exit to prevent infinite loop

    issues: list[str] = []

    # 1. Check that at least one fact has been recorded
    if facts.count() == 0:
        issues.append(
            'No facts recorded yet — call record_fact with key values before submitting'
        )

    # 2. Check for placeholder values in output
    if final_output is not None:
        output_str = str(final_output)
        placeholders = _PLACEHOLDER_PATTERNS.findall(output_str)
        if placeholders:
            issues.append(
                f'Output contains placeholder values: {", ".join(list(set(placeholders))[:5])}'
            )

    if not issues:
        return None

    return (
        'SUFFICIENCY CHECK FAILED — do not produce final output yet.\n\n'
        'Issues found:\n'
        + '\n'.join(f'- {i}' for i in issues)
        + '\n\nAddress these gaps before producing your final output. '
        'If information is genuinely unavailable, note it in your notes and '
        'remove the placeholder from your output.'
    )


# (plan amendment removed — no mid-execution Haiku amendment loop)


# ---------------------------------------------------------------------------
# Replan trigger checking
# ---------------------------------------------------------------------------


def _check_replan_triggers(
    triggers: list,
    round_num: int,
    scratch_pad: StructuredScratchPad | None,
    messages: list[dict],
    fire_counts: dict[str, int],
) -> str | None:
    """Check if any replan trigger should fire.

    Returns the trigger_id that fired, or None.
    """
    if not triggers:
        return None

    for trigger in triggers:
        tid = (
            trigger.trigger_id
            if hasattr(trigger, 'trigger_id')
            else trigger.get('trigger_id', '')
        )
        condition = (
            trigger.condition
            if hasattr(trigger, 'condition')
            else trigger.get('condition', '')
        )
        max_fires = (
            trigger.max_fires
            if hasattr(trigger, 'max_fires')
            else trigger.get('max_fires', 1)
        )

        if fire_counts.get(tid, 0) >= max_fires:
            continue

        # Check condition against scratch pad and recent messages
        if _trigger_condition_met(condition, scratch_pad, messages, round_num):
            fire_counts[tid] = fire_counts.get(tid, 0) + 1
            return tid

    return None


def _trigger_condition_met(
    condition: str,
    scratch_pad: StructuredScratchPad | None,
    messages: list[dict],
    _round_num: int,
) -> bool:
    """Evaluate a natural-language trigger condition heuristically.

    Looks for keyword signals in the scratch pad and recent messages.
    """
    condition_lower = condition.lower()

    # Check for keywords indicating the condition is about missing data
    if (
        any(kw in condition_lower for kw in ('missing', 'not found', 'unavailable'))
        and scratch_pad
    ):
        open_q = scratch_pad.read_section('open_questions')
        if open_q and len(open_q.strip().split('\n')) >= 3:  # noqa: PLR2004
            return True

    # Check for keywords about tool failures
    if any(kw in condition_lower for kw in ('tool fail', 'error', 'cannot')):
        # Look for recent error tool results
        error_count = 0
        for msg in messages[-6:]:
            content = msg.get('content', [])
            if isinstance(content, list):
                for blk in content:
                    if isinstance(blk, dict) and blk.get('is_error'):
                        error_count += 1
        if error_count >= 3:  # noqa: PLR2004
            return True

    # Check for keywords about wrong approach
    if (
        any(
            kw in condition_lower
            for kw in ('wrong approach', 'different strategy', 'replan')
        )
        and scratch_pad
    ):
        hypothesis = scratch_pad.read_section('current_hypothesis')
        if hypothesis and 'wrong' in hypothesis.lower():
            return True

    return False


# ---------------------------------------------------------------------------
# Sufficiency guard at tool boundaries
# ---------------------------------------------------------------------------


def _check_scratch_pad_sufficiency_guard(
    _tool_name: str,
    facts: FactsStore,
    _plan: PlanOutput,
    cost_tier: str,
) -> str | None:
    """Advisory guard: nudge toward output when facts table looks populated.

    Fires when the tool being called is medium or expensive cost tier
    and the agent has already recorded facts.

    Returns a suggestion message (injected as tool_result) or None.
    """
    if cost_tier == 'cheap':
        return None

    fact_count = facts.count()
    if fact_count == 0:
        return None

    return (
        f'SUFFICIENCY HINT: Your facts table already has {fact_count} recorded '
        f'value(s). You may have enough data to produce your final output. '
        f'Consider calling submit_output instead of making additional '
        f'{cost_tier}-cost tool calls. If you still need specific missing '
        f'data, proceed — but avoid redundant retrievals.'
    )


# (early answer Haiku check removed — deterministic budget guards handle this)


# ---------------------------------------------------------------------------
# Soft replan triggers — advisory nudges based on information needs
# ---------------------------------------------------------------------------


def _check_soft_replan_triggers(
    information_needs: InformationNeedsRegistry,
    round_num: int,
    max_rounds: int,
    plan: PlanOutput,  # noqa: ARG001
) -> str | None:
    """Check for soft replan conditions based on information needs progress.

    Returns an advisory message string (injected as a nudge) or None.
    These are NOT full replans — they are course-correction nudges.
    """
    all_needs = information_needs.list_all()
    if not all_needs:
        return None

    total = len(all_needs)
    not_attempted = information_needs.get_not_attempted()
    resolved = [n for n in all_needs if n.status == 'resolved']

    # --- Stale information needs ---
    # If >50% of needs are still not_attempted at 60% budget, nudge.
    budget_fraction = (round_num + 1) / max(max_rounds, 1)
    if (
        budget_fraction >= _STALE_NEEDS_BUDGET_FRACTION
        and len(not_attempted) > total / 2
    ):
        return (
            f'INFORMATION NEEDS WARNING: You are at round '
            f'{round_num + 1}/{max_rounds} ({budget_fraction:.0%} of budget) '
            f'but {len(not_attempted)}/{total} information needs are still '
            f'not attempted:\n'
            + '\n'.join(f'  - {n.description}' for n in not_attempted[:5])
            + '\n\nPrioritize searching for these needs NOW before you '
            'run out of budget. Mark needs as searched_not_found if '
            'you have genuinely tried and failed.'
        )

    # --- Single source research ---
    # If all resolved needs cite the same single source, warn.
    if len(resolved) >= _MIN_RESOLVED_FOR_SINGLE_SOURCE_WARN:
        all_sources: set[str] = set()
        for need in resolved:
            all_sources.update(need.sources_checked)
        if len(all_sources) == 1:
            return (
                f'SINGLE SOURCE WARNING: All {len(resolved)} resolved '
                f'information needs were answered from a single source '
                f'({next(iter(all_sources))}). Consider whether additional '
                f'sources could provide verification or complementary data. '
                f'This is advisory — proceed if the single source is '
                f'sufficient for the task.'
            )

    return None
