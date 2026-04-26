from __future__ import annotations

import logging
from typing import Any

from app.schemas.types import CallBudget, PlanOutput, StructuredScratchPad
from app.services.agent.llm_utils import extract_text, llm_tool_call, traced_llm_call

from .constants import (
    _ALIGNMENT_CHECK_TOOL,
    _ALIGNMENT_SYSTEM,
    _AMENDMENT_MODEL,
    _AMENDMENT_SYSTEM,
    _MAX_PLAN_AMENDMENTS,
    _MAX_SUFFICIENCY_BOUNCES,
    _PERSISTENT_ERROR_PATTERNS,
    _PLACEHOLDER_PATTERNS,
    _TRANSIENT_ERROR_PATTERNS,
)
from .context import _extract_plan_phase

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
    scratch_pad: StructuredScratchPad | None,
    plan: PlanOutput,
    final_output: Any,
    bounces: int,
) -> str | None:
    """Deterministic sufficiency gate. No LLM call.

    Returns a nudge message if the output is insufficient, None if OK.
    """
    if bounces >= _MAX_SUFFICIENCY_BOUNCES:
        return None  # allow exit to prevent infinite loop

    issues: list[str] = []

    # 1. Check open_questions in scratch pad
    if scratch_pad is not None:
        open_qs = scratch_pad.read_section('open_questions')
        if open_qs:
            unresolved = [
                line.strip().lstrip('- ')
                for line in open_qs.strip().split('\n')
                if line.strip() and line.strip() != '-'
            ]
            if len(unresolved) > 2:  # noqa: PLR2004
                issues.append(
                    f'You still have {len(unresolved)} open questions: '
                    + '; '.join(unresolved[:3])
                )

    # 2. Check extracted_values vs required fields
    if scratch_pad is not None:
        ev_count = scratch_pad.extracted_values_count()
        required_count = 0
        for hm in plan.eval_criteria.hard_metrics:
            if hm.metric_type == 'form_completeness':
                required_count += len(hm.check_params.get('required_fields', []))
        if required_count > 0 and ev_count < required_count:
            issues.append(
                f'Only {ev_count} extracted values for {required_count} required fields'
            )

    # 3. Check for placeholder values in output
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
        'If information is genuinely unavailable, record the gap in '
        'open_questions and remove the placeholder from your output.'
    )


# ---------------------------------------------------------------------------
# Lightweight plan amendment
# ---------------------------------------------------------------------------


def _maybe_amend_plan(  # noqa: PLR0911
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad | None,
    round_num: int,
    max_rounds: int,
    call_budget: CallBudget | None,
    _tracer: Any,
) -> str | None:
    """Attempt a lightweight plan amendment based on scratch pad divergence.

    Two-tier divergence detection:
    1. Cheap pre-filter: word overlap at 50% threshold skips obvious alignment.
    2. Haiku semantic check: structured tool call for actual divergence signal.

    If diverged, a second Haiku call rewrites the current plan phase.
    Returns the amended phase text or None.
    """
    from app.schemas.types import PlanAmendment

    if scratch_pad is None:
        return None
    # Need budget for alignment check (1 call) + potential amendment (1 call)
    from app.services.agent.llm_utils import has_budget

    if not has_budget(call_budget, 8):
        return None

    # Check if scratch pad has changed since last amendment check
    last_amendment_round = plan.amendments[-1].round_num if plan.amendments else -1
    if not scratch_pad.has_updates_since(last_amendment_round):
        return None

    # Extract current plan phase and scratch pad state
    current_phase = _extract_plan_phase(plan.plan_text, round_num, max_rounds)
    if not current_phase:
        return None

    hypothesis = scratch_pad.read_section('current_hypothesis')
    open_qs = scratch_pad.read_section('open_questions')
    if not hypothesis and not open_qs:
        return None

    # ---- Tier 1: Cheap pre-filter (word overlap) ----
    # If overlap is high (<=50% novel words) and few open questions,
    # skip the Haiku call — things are obviously aligned.
    _has_many_open_qs = bool(
        open_qs and len(open_qs.strip().split('\n')) > 3  # noqa: PLR2004
    )
    if hypothesis:
        hyp_words = set(hypothesis.lower().split())
        phase_words = set(current_phase.lower().split())
        novel_ratio = len(hyp_words - phase_words) / max(len(hyp_words), 1)
        if novel_ratio <= 0.5 and not _has_many_open_qs:  # noqa: PLR2004
            return None
    elif not _has_many_open_qs:
        return None

    # ---- Tier 2: Haiku semantic alignment check ----
    alignment_prompt = (
        f'## Plan Phase\n{current_phase}\n\n'
        f'## Current Hypothesis\n'
        f'{hypothesis[:1000] if hypothesis else "(none)"}\n\n'
        f'## Open Questions\n'
        f'{open_qs[:500] if open_qs else "(none)"}'
    )

    try:
        alignment_result = llm_tool_call(
            model=_AMENDMENT_MODEL,
            max_tokens=256,
            messages=[{'role': 'user', 'content': alignment_prompt}],
            system=_ALIGNMENT_SYSTEM,
            tool_schema=_ALIGNMENT_CHECK_TOOL,
            tool_name='check_alignment',
            call_budget=call_budget,
            trace_name='alignment-check',
        )

        if alignment_result is not None:
            is_aligned = alignment_result.get('aligned', True)
            alignment_reason = alignment_result.get('reason', '')

            logger.info(
                'Alignment check at round %d: aligned=%s reason=%s',
                round_num + 1,
                is_aligned,
                alignment_reason[:200],
            )

            if is_aligned:
                return None
        else:
            logger.debug(
                'Alignment check did not return tool call — skipping amendment'
            )
            return None

    except Exception:
        logger.warning(
            'Alignment check failed at round %d — skipping amendment',
            round_num + 1,
            exc_info=True,
        )
        return None

    # ---- Alignment check says diverged — amend the plan phase ----
    sp_summary = scratch_pad.to_summary()
    prompt = (
        f'## Original Plan Phase\n{current_phase}\n\n'
        f'## Agent Working Notes\n{sp_summary[:2000]}\n\n'
        f'## Progress\nRound {round_num + 1}/{max_rounds}'
    )

    try:
        response = traced_llm_call(
            model=_AMENDMENT_MODEL,
            max_tokens=512,
            messages=[{'role': 'user', 'content': prompt}],
            system=_AMENDMENT_SYSTEM,
            call_budget=call_budget,
            trace_name='plan-amendment',
        )

        amended_text = extract_text(response)

        if not amended_text.strip():
            return None

        # Record the amendment
        plan.amendments.append(
            PlanAmendment(
                round_num=round_num,
                original_phase=current_phase[:500],
                amended_phase=amended_text.strip()[:500],
                reason=f'Semantic divergence: {alignment_reason[:200]}',
            )
        )

        # Splice amended text into plan_text
        plan.plan_text = (
            plan.plan_text
            + f'\n\n[Amendment at round {round_num + 1}]\n'
            + amended_text.strip()
        )

        logger.info(
            'Plan amended at round %d (amendment %d/%d)',
            round_num + 1,
            len(plan.amendments),
            _MAX_PLAN_AMENDMENTS,
        )
        return amended_text.strip()

    except Exception:
        logger.warning(
            'Plan amendment failed at round %d', round_num + 1, exc_info=True
        )
        return None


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
# Scratch-pad sufficiency guard at tool boundaries
# ---------------------------------------------------------------------------


def _check_scratch_pad_sufficiency_guard(
    _tool_name: str,
    scratch_pad: StructuredScratchPad | None,
    plan: PlanOutput,
    cost_tier: str,
) -> str | None:
    """Advisory guard: nudge toward output when evidence looks complete.

    Fires when:
    - The tool being called is medium or expensive cost tier
    - The scratch pad has at least as many extracted values as
      the form_completeness required fields count

    Returns a suggestion message (injected as tool_result) or None.
    """
    if cost_tier == 'cheap':
        return None
    if scratch_pad is None:
        return None

    ev_count = scratch_pad.extracted_values_count()
    if ev_count == 0:
        return None

    required_count = 0
    for hm in plan.eval_criteria.hard_metrics:
        if hm.metric_type == 'form_completeness':
            required_count += len(hm.check_params.get('required_fields', []))

    if required_count == 0 or ev_count < required_count:
        return None

    return (
        f'SUFFICIENCY HINT: Your scratch pad already has {ev_count} extracted '
        f'values (>= {required_count} required fields). You may have enough '
        f'data to produce your final output. Consider calling submit_output '
        f'instead of making additional {cost_tier}-cost tool calls. '
        f'If you still need specific missing data, proceed — but avoid '
        f'redundant retrievals.'
    )
