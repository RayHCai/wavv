from __future__ import annotations

import datetime as _datetime
import hashlib as _hashlib
import json as _json_mod
import logging
import re
import time
from pathlib import Path as _Path
from typing import Any

from app.core.constants import ModelName, ToolName
from app.schemas.types import (
    BudgetExhaustedError,
    CallBudget,
    EvidenceEntry,
    ExecutionBudget,
    PlanOutput,
    ProgressTracker,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
    UnresolvedGap,
)
from app.services.agent.context_assembler import (
    format_resource_ids as _format_resource_ids,
)
from app.services.agent.core_api_client import get_core_api_client
from app.services.agent.json_utils import extract_json_object
from app.services.agent.llm_utils import (
    extract_text,
    extract_tool_call,
    get_client,
    system_with_cache,
    traced_llm_call,
)
from app.services.agent.observability import AgentTracer
from app.services.agent.tools import bash, download, file_tools, mcp_client, python_tool
from app.services.agent.tools.docling_utils import extract_docling_text, is_docling_json

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Structural constants (not driven by complexity)
# ---------------------------------------------------------------------------

# Conversation history persistence
_CONVERSATION_HISTORY_SUBDIR = 'conversations'
_SEARCH_MAX_RESULTS = 20
_SEARCH_CONTEXT_CHARS = 500

_COMPRESS_THRESHOLD = 3000  # tool_result content above this is compressed in old rounds

# Nudge heuristics (hardcoded — not per-skill configurable)
_NUDGE_IDLE_ROUNDS = 5
_NUDGE_COOLDOWN = 3

# Loop structural constants — never scale with task complexity.
_CHECKPOINT_INTERVAL = 5
_ERROR_CIRCUIT_BREAKER_THRESHOLD = 5

# Sufficiency gate — max times we reject a premature exit
_MAX_SUFFICIENCY_BOUNCES = 2

# Plan amendment — max lightweight plan revisions per execution
_MAX_PLAN_AMENDMENTS = 3

# Context materialization — write large tool results to workspace files
_MATERIALIZATION_THRESHOLD = 8_000
_MATERIALIZATION_MODEL = ModelName.HAIKU
_MATERIALIZATION_SUBDIR = 'context'

# ---------------------------------------------------------------------------
# Tool cost tiers — used for cost-aware tool selection prompting
# ---------------------------------------------------------------------------

_TOOL_COST_TIERS: dict[str, str] = {
    ToolName.BASH: 'cheap',
    ToolName.DOWNLOAD: 'cheap',
    ToolName.EXCEL_INSPECT: 'cheap',
    ToolName.EXCEL_READ_RANGE: 'cheap',
    ToolName.HTTP_CALL: 'medium',
    ToolName.PYTHON: 'medium',
    ToolName.SPAWN_SUB_AGENT: 'expensive',
    ToolName.SPAWN_SUB_AGENTS: 'expensive',
    ToolName.WEB_SEARCH: 'medium',
    ToolName.WEB_FETCH: 'medium',
    ToolName.SITE_TRAVERSE: 'expensive',
}

_MCP_CHEAP_PATTERNS = ('get_', 'download_', 'list_', 'read_')
_MCP_EXPENSIVE_PATTERNS = ('create_', 'analyze_', 'search_')

_COST_AWARENESS_PROMPT = (
    '\n\n## Tool Cost Awareness\n\n'
    'Tools are annotated with cost tiers: [Cost: cheap], [Cost: medium], [Cost: expensive].\n'
    'Before calling a tool, consider what information you need and pick the cheapest tool '
    'that provides it:\n'
    '- Prefer direct file access over search when you know the document ID\n'
    '- Prefer excel_inspect before excel_read_range (inspect is cheaper, gives structure)\n'
    '- Prefer single MCP calls over sub-agent spawns for simple lookups\n'
    '- Use sub-agents only when genuinely parallel independent work is needed\n'
    '- Track your remaining budget — when running low, skip expensive tools entirely'
)

# ---------------------------------------------------------------------------
# Error classification for circuit breaker
# ---------------------------------------------------------------------------

_TRANSIENT_ERROR_PATTERNS = (
    'timeout',
    'timed out',
    'rate limit',
    'rate_limit',
    '429',
    '503',
    '502',
    '504',
    'connection',
    'connect',
    'temporarily unavailable',
    'service unavailable',
    'retry',
    'overloaded',
    'too many requests',
)

_PERSISTENT_ERROR_PATTERNS = (
    '401',
    '403',
    '404',
    'unauthorized',
    'forbidden',
    'not found',
    'invalid',
    'permission denied',
    'authentication',
    'does not exist',
)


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


# Inner MCP tool name substrings that indicate a "fetch download URL" call.
# When the requested document is already in the download manifest with a
# valid file on disk, these calls are intercepted and a synthetic result
# is returned so the LLM never issues a redundant download_file call.
_DOWNLOAD_URL_TOOL_PATTERNS = ('download_url',)


# ---------------------------------------------------------------------------
# Mid-execution nudge detection
# ---------------------------------------------------------------------------

# Async poll limiter
_ASYNC_MAX_POLLS = 2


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


def _detect_progress_nudge(
    round_num: int,
    max_rounds: int,
    final_output: Any,
    idle_count: int,
    idle_threshold: int,
    *,
    time_remaining: float | None = None,
) -> str | None:
    """Consolidated nudge: fires on idle stagnation OR sparse midpoint."""
    if final_output is not None:
        return None

    remaining = max_rounds - round_num - 1

    is_idle = idle_count >= idle_threshold
    midpoint = max_rounds // 2
    is_sparse_midpoint = round_num == midpoint

    if not is_idle and not is_sparse_midpoint:
        return None

    time_part = (
        f' ({int(time_remaining)}s remaining)' if time_remaining is not None else ''
    )
    reason = 'STAGNATION' if is_idle else 'MIDPOINT CHECK'

    next_action = (
        'If all research is complete, produce your final JSON output NOW. '
        'Set requires_human_review: true for any remaining gaps.'
    )

    return (
        f'PROGRESS CHECK ({reason}): {remaining} rounds left{time_part}.\n\n'
        f'NEXT ACTION: {next_action}'
    )


# ---------------------------------------------------------------------------
# Plan step injection (lightweight self-alignment, no extra LLM call)
# ---------------------------------------------------------------------------

_PLAN_ALIGNMENT_INTERVAL = 3  # inject every N rounds


def _extract_plan_phase(plan_text: str, round_num: int, max_rounds: int) -> str:
    """Extract the relevant phase of the plan for the current round.

    Splits plan by bullet points or paragraphs and estimates which
    section corresponds to the current progress.
    """
    if not plan_text:
        return ''

    # Split by bullet points, numbered items, or double newlines
    import re as _re_plan

    sections = _re_plan.split(r'\n(?=[-*•\d]\.?\s)', plan_text)
    if len(sections) <= 1:
        sections = plan_text.split('\n\n')
    sections = [s.strip() for s in sections if s.strip()]

    if not sections:
        return plan_text[:500]

    # Estimate which section we're in based on progress
    progress = round_num / max(max_rounds, 1)
    idx = min(int(progress * len(sections)), len(sections) - 1)

    # Return current + next section for context
    result = sections[idx]
    if idx + 1 < len(sections):
        result += '\n' + sections[idx + 1]

    return result[:600]


# ---------------------------------------------------------------------------
# Sufficiency gate — prevent premature output
# ---------------------------------------------------------------------------

_PLACEHOLDER_PATTERNS = re.compile(
    r'\b(TBD|TODO|PLACEHOLDER|N/?A|unknown|not\s+found|pending)\b', re.IGNORECASE
)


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

_AMENDMENT_MODEL = ModelName.HAIKU

_ALIGNMENT_SYSTEM = system_with_cache(
    "You check whether an agent's working state (hypothesis + open questions) "
    'still aligns with the current plan phase. Determine if the agent has '
    'discovered information that makes the plan phase irrelevant or misdirected.'
)

_AMENDMENT_SYSTEM = system_with_cache(
    'You revise execution plan phases based on new information discovered '
    'by the agent. Produce a revised plan phase that reflects what the agent '
    'has learned. Keep the same structure but adjust strategy based on findings. '
    'Be concise (max 300 words). Output ONLY the revised plan text.'
)

_ALIGNMENT_CHECK_TOOL: dict = {
    'name': 'check_alignment',
    'description': 'Check if scratch pad state aligns with plan phase intent.',
    'input_schema': {
        'type': 'object',
        'required': ['aligned', 'reason'],
        'properties': {
            'aligned': {
                'type': 'boolean',
                'description': (
                    'True if the scratch pad state is consistent with '
                    'the plan phase intent.'
                ),
            },
            'reason': {
                'type': 'string',
                'description': (
                    'Brief explanation of why alignment holds or diverges.'
                ),
            },
        },
    },
}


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
    if call_budget is not None and call_budget.remaining < 8:  # noqa: PLR2004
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
    # If overlap is high (≤50% novel words) and few open questions,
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
        alignment_response = traced_llm_call(
            model=_AMENDMENT_MODEL,
            max_tokens=256,
            messages=[{'role': 'user', 'content': alignment_prompt}],
            system=_ALIGNMENT_SYSTEM,
            tools=[_ALIGNMENT_CHECK_TOOL],
            tool_choice={'type': 'tool', 'name': 'check_alignment'},
            call_budget=call_budget,
            trace_name='alignment-check',
        )

        alignment_result = extract_tool_call(alignment_response, 'check_alignment')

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


def _extract_async_id(inputs: dict) -> str | None:
    """Extract the async resource ID from a get/poll tool call's inputs."""
    for key in ('conversation_id', 'conversationId', 'task_id', 'taskId', 'id'):
        val = inputs.get(key)
        if val:
            return str(val)
    return None


# ---------------------------------------------------------------------------
# Conversation history persistence helpers
# ---------------------------------------------------------------------------


def _conversation_dir(workspace_dir: str) -> str:
    """Return the path to the conversations subdirectory, creating it if needed."""
    d = _Path(workspace_dir) / _CONVERSATION_HISTORY_SUBDIR
    d.mkdir(parents=True, exist_ok=True)
    return str(d)


def _conversation_file_path(
    workspace_dir: str,
    step_number: int,
    *,
    fmt: str = 'jsonl',
) -> str:
    """Return the file path for a step's conversation file.

    ``fmt='jsonl'`` (default) returns the append-only JSONL path.
    ``fmt='json'`` returns the legacy monolithic JSON path.
    """
    ext = 'jsonl' if fmt == 'jsonl' else 'json'
    return str(
        _Path(_conversation_dir(workspace_dir)) / f'step_{step_number:03d}.{ext}'
    )


def _serialize_messages(messages: list[dict]) -> list[dict]:
    """Serialize messages to JSON-safe dicts.

    Handles Anthropic content blocks (Pydantic objects) via ``.model_dump()``.
    """
    serialized: list[dict] = []
    for msg in messages:
        out: dict[str, Any] = {'role': msg['role']}
        content = msg.get('content')
        if isinstance(content, str):
            out['content'] = content
        elif isinstance(content, list):
            items: list[Any] = []
            for item in content:
                if hasattr(item, 'model_dump'):
                    items.append(item.model_dump())
                elif isinstance(item, dict):
                    items.append(item)
                else:
                    # Attempt structured extraction before falling back to str()
                    extracted = {}
                    for attr in ('id', 'type', 'name', 'input', 'text'):
                        val = getattr(item, attr, None)
                        if val is not None:
                            extracted[attr] = val
                    if extracted and 'type' in extracted:
                        items.append(extracted)
                        logger.warning(
                            'Serialized non-standard content block via attribute extraction: type=%s',
                            extracted.get('type'),
                        )
                    else:
                        items.append({'type': 'text', 'text': repr(item)})
                        logger.warning(
                            'Content block serialized via repr() into text block (type=%s): %s',
                            type(item).__name__,
                            repr(item)[:200],
                        )
            out['content'] = items
        elif content is None:
            out['content'] = ''
        elif hasattr(content, 'model_dump'):
            out['content'] = _json_mod.dumps(content.model_dump())
        else:
            try:
                out['content'] = _json_mod.dumps(content)
            except (TypeError, ValueError):
                out['content'] = repr(content)
                logger.warning(
                    'Message content serialized via repr() fallback (type=%s)',
                    type(content).__name__,
                )
        serialized.append(out)
    return serialized


def _save_step_conversation(
    workspace_dir: str,
    step_number: int,
    step_description: str,
    messages: list[dict],
    *,
    last_saved_count: int = 0,
) -> int:
    """Append new messages to a JSONL conversation file.

    Only writes messages from index ``last_saved_count`` onward so that
    repeated checkpoints are incremental (no full-file rewrite).

    Returns the new total message count for the caller to track.
    """
    new_messages = messages[last_saved_count:]
    if not new_messages:
        return len(messages)

    path = _conversation_file_path(workspace_dir, step_number, fmt='jsonl')
    timestamp = _datetime.datetime.now(_datetime.timezone.utc).isoformat()

    with _Path(path).open('a', encoding='utf-8') as f:
        for msg in _serialize_messages(new_messages):
            line = {
                'step_number': step_number,
                'step_description': step_description,
                'timestamp': timestamp,
                **msg,
            }
            f.write(_json_mod.dumps(line) + '\n')

    logger.debug(
        'Appended %d messages (total %d) for step %d to %s',
        len(new_messages),
        len(messages),
        step_number,
        path,
    )
    return len(messages)


def _truncate_conversation_messages(
    messages: list[dict],
    budget: int,
) -> tuple[list[dict], int]:
    """Truncate messages to fit within a character budget.

    Strategy:
    - ALWAYS keep the first user message (the step instruction).
    - Group remaining messages into rounds (assistant + following user).
    - Keep most-recent complete rounds that fit.
    - Cutting at round boundaries avoids orphaned tool_use/tool_result pairs.

    Returns ``(truncated_messages, chars_used)``.
    """
    if not messages:
        return [], 0

    first_msg = messages[0]
    first_len = len(_json_mod.dumps(first_msg, default=str))

    if first_len >= budget:
        truncated_first = dict(first_msg)
        content = truncated_first.get('content', '')
        if isinstance(content, str) and len(content) > budget - 100:
            truncated_first['content'] = content[: budget - 100] + '\n... [truncated]'
        return [truncated_first], budget

    remaining_budget = budget - first_len

    # Group remaining messages into rounds (assistant + following user = atomic unit).
    # This ensures tool_use blocks always stay paired with their tool_result responses.
    rounds: list[list[dict]] = []
    current_round: list[dict] = []
    for msg in messages[1:]:
        current_round.append(msg)
        if msg.get('role') == 'user':
            rounds.append(current_round)
            current_round = []
    if current_round:
        rounds.append(current_round)

    # Keep most-recent complete rounds that fit
    kept_rounds: list[list[dict]] = []
    for rnd in reversed(rounds):
        rnd_len = sum(len(_json_mod.dumps(m, default=str)) for m in rnd)
        if rnd_len <= remaining_budget:
            kept_rounds.append(rnd)
            remaining_budget -= rnd_len
        else:
            break

    kept_rounds.reverse()
    result = [first_msg]
    for rnd in kept_rounds:
        result.extend(rnd)

    chars_used = budget - remaining_budget
    return result, chars_used


def _compress_old_tool_results(
    messages: list[dict],
    round_num: int,
    keep_recent: int = 5,
) -> None:
    """In-place compression of tool results from rounds older than *keep_recent*.

    Large ``tool_result`` content blocks (>3000 chars) from old rounds are
    replaced with a prefix and a pointer to
    ``search_conversation_history``.  Compression is progressive: oldest
    messages get a shorter prefix (200 chars) while newer-but-old messages
    keep more detail (up to 400 chars).
    """
    if round_num < keep_recent:
        return

    # Count assistant messages to find the cutoff index — everything
    # before the (round_num - keep_recent)-th assistant message is old.
    assistant_count = 0
    cutoff_idx = len(messages)
    for i, msg in enumerate(messages):
        if msg.get('role') == 'assistant':
            assistant_count += 1
            if assistant_count > round_num - keep_recent:
                cutoff_idx = i
                break

    for i in range(cutoff_idx):
        msg = messages[i]
        if msg.get('role') != 'user' or not isinstance(msg.get('content'), list):
            continue
        # Progressive prefix: oldest messages get more aggressive truncation
        age_factor = i / max(cutoff_idx, 1)  # 0.0 = oldest, ~1.0 = newest
        prefix_len = max(200, int(400 * age_factor))
        new_content: list[Any] = []
        changed = False
        for blk in msg['content']:
            if (
                isinstance(blk, dict)
                and blk.get('type') == 'tool_result'
                and isinstance(blk.get('content'), str)
                and len(blk['content']) > _COMPRESS_THRESHOLD
            ):
                new_content.append(
                    {
                        **blk,
                        'content': (
                            blk['content'][:prefix_len]
                            + '\n... [compressed — use search_conversation_history'
                            ' to retrieve full content]'
                        ),
                    }
                )
                changed = True
            else:
                new_content.append(blk)
        if changed:
            messages[i] = {**msg, 'content': new_content}


def _extract_block_text(blk: dict) -> str:  # noqa: PLR0911
    """Extract searchable text from a content block."""
    block_type = blk.get('type', '')
    if block_type == 'text':
        return blk.get('text', '')
    if block_type == 'tool_use':
        return (
            f'Tool: {blk.get("name", "")}\nInput: '
            f'{_json_mod.dumps(blk.get("input", {}), default=str)}'
        )
    if block_type == 'tool_result':
        tc = blk.get('content', '')
        if isinstance(tc, str):
            return tc
        if isinstance(tc, list):
            return ' '.join(
                part.get('text', '') if isinstance(part, dict) else str(part)
                for part in tc
            )
        if isinstance(tc, dict):
            return _json_mod.dumps(tc, default=str)
        return repr(tc)
    return ''


def _match_content_block(
    blk: dict,
    query_lower: str,
    step_num: int,
    msg_role: str,
    tool_name: str | None,
) -> dict | None:
    """Try to match *query_lower* against a single content block.

    Returns a match dict or ``None``.
    """
    if not isinstance(blk, dict):
        return None

    block_type = blk.get('type', '')
    block_tool = blk.get('name', '')

    if tool_name is not None:
        if block_type == 'tool_use' and tool_name.lower() not in block_tool.lower():
            return None
        if block_type not in ('tool_use', 'tool_result'):
            return None

    block_text = _extract_block_text(blk)
    idx = block_text.lower().find(query_lower)
    if idx >= 0:
        start = max(0, idx - _SEARCH_CONTEXT_CHARS // 2)
        end = min(len(block_text), idx + len(query_lower) + _SEARCH_CONTEXT_CHARS // 2)
        return {
            'step': step_num,
            'role': msg_role,
            'block_type': block_type,
            'tool': block_tool,
            'context': block_text[start:end],
        }
    return None


def _match_message(
    msg: dict,
    query_lower: str,
    step_num: int,
    role_filter: str | None,
    tool_name: str | None,
) -> list[dict]:
    """Return all matches inside a single message dict."""
    msg_role = msg.get('role', '')
    if role_filter is not None and msg_role != role_filter:
        return []

    hits: list[dict] = []
    content = msg.get('content', '')

    if isinstance(content, list):
        for blk in content:
            hit = _match_content_block(blk, query_lower, step_num, msg_role, tool_name)
            if hit:
                hits.append(hit)
    elif isinstance(content, str):
        if tool_name is not None:
            return []
        idx = content.lower().find(query_lower)
        if idx >= 0:
            start = max(0, idx - _SEARCH_CONTEXT_CHARS // 2)
            end = min(len(content), idx + len(query_lower) + _SEARCH_CONTEXT_CHARS // 2)
            hits.append(
                {
                    'step': step_num,
                    'role': msg_role,
                    'block_type': 'text',
                    'tool': '',
                    'context': content[start:end],
                }
            )
    return hits


def _search_jsonl_file(
    fpath: str,
    query_lower: str,
    step_number: int | None,
    role: str | None,
    tool_name: str | None,
    budget: int,
) -> list[dict]:
    """Search a JSONL conversation file line-by-line (no full-file load)."""
    matches: list[dict] = []
    try:
        with _Path(fpath).open(encoding='utf-8') as f:
            for file_line in f:
                if len(matches) >= budget:
                    break
                raw_line = file_line.strip()
                if not raw_line:
                    continue
                try:
                    entry = _json_mod.loads(raw_line)
                except _json_mod.JSONDecodeError:
                    continue

                sn = entry.get('step_number', 0)
                if step_number is not None and sn != step_number:
                    continue

                for hit in _match_message(entry, query_lower, sn, role, tool_name):
                    matches.append(hit)
                    if len(matches) >= budget:
                        break
    except OSError:
        pass
    return matches


def _search_json_file(
    fpath: str,
    query_lower: str,
    step_number: int | None,
    role: str | None,
    tool_name: str | None,
    budget: int,
) -> list[dict]:
    """Search a legacy monolithic JSON conversation file."""
    matches: list[dict] = []
    try:
        with _Path(fpath).open(encoding='utf-8') as f:
            conv = _json_mod.load(f)
    except (FileNotFoundError, _json_mod.JSONDecodeError):
        return []

    sn = conv.get('step_number', 0)
    if step_number is not None and sn != step_number:
        return []

    for msg in conv.get('messages', []):
        if len(matches) >= budget:
            break
        for hit in _match_message(msg, query_lower, sn, role, tool_name):
            matches.append(hit)
            if len(matches) >= budget:
                break
    return matches


def _search_conversation_history(
    workspace_dir: str,
    query: str,
    step_number: int | None = None,
    role: str | None = None,
    tool_name: str | None = None,
    summarize: bool = False,
    call_budget: CallBudget | None = None,
    tracer: AgentTracer | None = None,
) -> str:
    """Search across stored conversation files using keyword matching.

    Supports both JSONL (new) and JSON (legacy) checkpoint formats.
    JSONL files are searched line-by-line without loading the full file.
    """
    conv_dir_path = _Path(workspace_dir) / _CONVERSATION_HISTORY_SUBDIR

    step_files: list[str] = []
    try:
        for entry in sorted(conv_dir_path.iterdir()):
            if entry.name.startswith('step_') and entry.name.endswith(
                ('.jsonl', '.json')
            ):
                step_files.append(str(entry))
    except FileNotFoundError:
        return 'No conversation history available yet.'

    if not step_files:
        return 'No conversation history available yet.'

    query_lower = query.lower()

    matches: list[dict] = []

    for fpath in step_files:
        remaining = _SEARCH_MAX_RESULTS - len(matches)
        if remaining <= 0:
            break
        if fpath.endswith('.jsonl'):
            matches.extend(
                _search_jsonl_file(
                    fpath, query_lower, step_number, role, tool_name, remaining
                )
            )
        else:
            matches.extend(
                _search_json_file(
                    fpath, query_lower, step_number, role, tool_name, remaining
                )
            )

    if not matches:
        return f'No matches found for pattern: {query}'

    formatted_parts = [f'Found {len(matches)} match(es) for "{query}":\n']
    for i, m_item in enumerate(matches, 1):
        formatted_parts.append(
            f'[{i}] Step {m_item["step"]} | {m_item["role"]} | '
            f'{m_item["block_type"]}'
            + (f' ({m_item["tool"]})' if m_item['tool'] else '')
            + f'\n{m_item["context"]}\n'
        )
    raw_result = '\n'.join(formatted_parts)

    if summarize and matches:
        try:
            _summary_system = (
                'Summarize the search results concisely. '
                'Focus on key findings and values.'
            )
            _summary_messages = [
                {
                    'role': 'user',
                    'content': (
                        'Summarize these conversation history search '
                        'results:\n\n' + raw_result
                    ),
                }
            ]
            summary_response = traced_llm_call(
                model=ModelName.HAIKU,
                max_tokens=512,
                messages=_summary_messages,
                system=system_with_cache(_summary_system),
                call_budget=call_budget,
                tracer=tracer,
                trace_name='conversation-history-summarization',
            )

            summary_text = extract_text(summary_response)

            if summary_text:
                return (
                    f'Summary of {len(matches)} matches for '
                    f'"{query}":\n\n{summary_text}'
                )
        except Exception:
            logger.warning(
                'search_conversation_history: LLM summarization failed, returning raw',
                exc_info=True,
            )

    return raw_result


# ---------------------------------------------------------------------------
# Tool dispatch registry
# ---------------------------------------------------------------------------


def _dispatch_tool(  # noqa: PLR0911
    tool_name: str,
    inputs: dict,
    *,
    task: TaskRequest,
    mcp_tools: list[dict] | None = None,  # noqa: ARG001
    download_manifest: Any | None = None,
    _dispatch_ctx: dict[str, Any] | None = None,
) -> Any:
    """Route a tool call to the correct implementation."""
    _dispatch_ctx = _dispatch_ctx or {}
    if tool_name == ToolName.BASH:
        return bash.run_command(**inputs)

    if tool_name == ToolName.PYTHON:
        code = inputs.get('code', '')
        if not code:
            for key in ('script', 'source', 'source_code', 'python_code'):
                if inputs.get(key):
                    code = inputs[key]
                    break
        if not code:
            return {
                'exit_code': 1,
                'stdout': '',
                'stderr': (
                    'ERROR: python3 tool called with empty code. '
                    'This usually means your previous response was '
                    'truncated. Break your work into smaller steps.'
                ),
            }
        return python_tool.run_python(code=code, workdir=inputs.get('workdir'))

    if tool_name == ToolName.DOWNLOAD:
        return download.download_file(**inputs, manifest=download_manifest)

    if tool_name == ToolName.EXCEL_INSPECT:
        from app.services.agent.tools.excel_structure import inspect_workbook

        return inspect_workbook(**inputs)

    if tool_name == ToolName.EXCEL_READ_RANGE:
        from app.services.agent.tools.excel_structure import cell_range

        return cell_range(**inputs)

    if tool_name in file_tools.TOOL_FUNCTIONS:
        return file_tools.TOOL_FUNCTIONS[tool_name](**inputs)

    if mcp_client.is_mcp_tool(tool_name):
        inner_name = mcp_client.strip_mcp_prefix(tool_name)
        return mcp_client.call_tool(
            tool_name=inner_name,
            inputs=inputs,
            token=task.auth_token,
        )

    if tool_name == ToolName.SPAWN_SUB_AGENT:
        from app.services.agent.sub_agent import spawn_sub_agent

        return spawn_sub_agent(
            parent_task=task,
            goal=inputs['goal'],
            inputs=inputs.get('inputs'),
            skill_hints=inputs.get('skill_hints'),
            eval_metric_ids=inputs.get('eval_metric_ids'),
            budget_slice=_dispatch_ctx.get('budget_slice'),
            parent_scratch_pad=_dispatch_ctx.get('scratch_pad'),
            parent_eval_criteria=_dispatch_ctx.get('eval_criteria'),
        )

    if tool_name == ToolName.SPAWN_SUB_AGENTS:
        from app.services.agent.sub_agent import SubAgentSpec, spawn_sub_agents_parallel

        _specs = [SubAgentSpec(**s) for s in inputs['agents']]
        return spawn_sub_agents_parallel(
            parent_task=task,
            specs=_specs,
            parent_budget=_dispatch_ctx['parent_budget'],
            parent_remaining_rounds=_dispatch_ctx.get('remaining_rounds', 20),
            parent_scratch_pad=_dispatch_ctx.get('scratch_pad'),
            parent_eval_criteria=_dispatch_ctx.get('eval_criteria'),
        )

    if tool_name == ToolName.HTTP_CALL:
        from app.services.agent.tools.http_tool import http_call as _http_call

        return _http_call(**inputs)

    if tool_name == ToolName.WEB_SEARCH:
        from app.services.agent.tools.web_search import web_search as _web_search

        return _web_search(**inputs)

    if tool_name == ToolName.WEB_FETCH:
        from app.services.agent.tools.web_fetch import web_fetch as _web_fetch

        return _web_fetch(**inputs)

    if tool_name == ToolName.SITE_TRAVERSE:
        from app.services.agent.tools.site_traversal import (
            site_traverse as _site_traverse,
        )

        return _site_traverse(**inputs)

    msg = f'Unknown tool: {tool_name!r}'
    raise ValueError(msg)


# Parallel MCP dispatch


def _dispatch_mcp_batch_sync(
    calls: list[tuple[str, dict, str]],
    *,
    task: TaskRequest,
    mcp_tools: list[dict] | None = None,
    download_manifest: Any | None = None,
) -> list[tuple[str, Any, Exception | None]]:
    """Dispatch multiple MCP tool calls concurrently.

    *calls* is a list of ``(tool_name, inputs, block_id)`` tuples.

    Returns a list of ``(block_id, result, error)`` tuples in the same order
    as *calls*.  Uses a thread pool to avoid blocking the event loop (sync
    httpx inside each call).
    """
    from concurrent.futures import ThreadPoolExecutor, as_completed

    if len(calls) <= 1:
        # Single call — no parallelism needed
        name, inputs, block_id = calls[0]
        try:
            result = _dispatch_tool(
                name,
                inputs,
                task=task,
                mcp_tools=mcp_tools,
                download_manifest=download_manifest,
            )
        except Exception as exc:
            return [(block_id, None, exc)]
        else:
            return [(block_id, result, None)]

    futures_map = {}
    results_list: list[tuple[str, Any, Exception | None]] = [('', None, None)] * len(
        calls
    )

    with ThreadPoolExecutor(max_workers=min(len(calls), 4)) as pool:
        for idx, (name, inputs, block_id) in enumerate(calls):
            fut = pool.submit(
                _dispatch_tool,
                name,
                inputs,
                task=task,
                mcp_tools=mcp_tools,
                download_manifest=download_manifest,
            )
            futures_map[fut] = (idx, block_id)

        for fut in as_completed(futures_map):
            idx, block_id = futures_map[fut]
            fut_err = fut.exception()
            if fut_err is not None:
                results_list[idx] = (block_id, None, Exception(str(fut_err)))
            else:
                results_list[idx] = (block_id, fut.result(), None)

    return results_list


# ---------------------------------------------------------------------------
# Smart output summarization
# ---------------------------------------------------------------------------


def _is_empty_tool_output(output: Any) -> bool:
    """Return True if *output* is empty/null — should not be cached."""
    if output is None:
        return True
    if output in ([], '', {}):
        return True
    # Structured error dicts from mcp_client (contain 'error' key)
    return isinstance(output, dict) and 'error' in output and 'hint' in output


def _summarize_large_output(output_str: str, limit: int) -> str:
    """
    Intelligently truncate a large tool output string.

    - If the string is within *limit*, return as-is.
    - If it looks like a Python tool result dict whose ``stdout`` contains
      Docling JSON, extract only the text content.
    - Otherwise, apply head + tail truncation so the LLM sees the beginning
      and end of the output.
    """
    if len(output_str) <= limit:
        return output_str

    # The Python tool returns {'exit_code': ..., 'stdout': ..., 'stderr': ...}.
    # Try to detect Docling JSON inside stdout.
    import ast
    import json

    try:
        # output_str is str(dict), try to recover it
        parsed = ast.literal_eval(output_str)
        if isinstance(parsed, dict) and 'stdout' in parsed:
            stdout = parsed['stdout']
            stripped = stdout.strip()
            if stripped.startswith('{'):
                try:
                    doc = json.loads(stripped)
                    if is_docling_json(doc):
                        text = extract_docling_text(doc)
                        result = (
                            f'{{"exit_code": {parsed.get("exit_code", 0)}, '
                            f'"stdout": "[Docling text extracted]\\n{text[:limit]}", '
                            f'"stderr": {json.dumps(parsed.get("stderr", ""))}}}'
                        )
                        return result[:limit]
                except (json.JSONDecodeError, ValueError):
                    pass
    except (ValueError, SyntaxError):
        pass

    # Also try raw JSON string (not wrapped in a Python dict)
    stripped = output_str.strip()
    if stripped.startswith('{'):
        try:
            doc = json.loads(stripped)
            if is_docling_json(doc):
                text = extract_docling_text(doc)
                prefix = '[Docling text extracted]\n'
                return (prefix + text)[:limit]
        except (json.JSONDecodeError, ValueError):
            pass

    # Fallback: head + tail truncation
    head = limit * 3 // 4
    tail = limit // 4 - 40  # leave room for the separator
    return (
        output_str[:head]
        + '\n\n... [truncated — output too large] ...\n\n'
        + output_str[-tail:]
    )


def _materialize_tool_result(
    content: str,
    tool_name: str,
    round_num: int,
    workspace_dir: str,
    call_budget: CallBudget | None,
    tracer: Any | None = None,
) -> str:
    """Write a large tool result to a workspace file and return a summary.

    The full content is persisted as a structured JSON file under
    ``{workspace_dir}/context/``.  A Haiku summary replaces the inline
    content in the conversation, reducing context pressure.

    Returns the replacement string for the message content.
    """
    content_hash = _hashlib.sha256(content.encode()).hexdigest()[:8]
    safe_name = re.sub(r'[^a-zA-Z0-9_-]', '_', tool_name)
    filename = f'{safe_name}_{round_num}_{content_hash}.json'
    context_dir = _Path(workspace_dir) / _MATERIALIZATION_SUBDIR
    context_dir.mkdir(parents=True, exist_ok=True)
    file_path = str(context_dir / filename)

    # Attempt Haiku summary
    summary = ''
    if call_budget is None or call_budget.remaining >= 10:  # noqa: PLR2004
        summary_prompt = (
            'Extract and list the key data values from this content: '
            'identifiers (EIN, SSN, account numbers), dollar amounts, dates, '
            'names, form numbers/types, and any other concrete values that '
            'a downstream task might need. Format as a bullet list of '
            '"field: value" pairs. Then in one sentence describe the '
            'document structure.\n\n'
            f'Content (first 6000 chars):\n{content[:6000]}'
        )
        try:
            mat_response = traced_llm_call(
                model=_MATERIALIZATION_MODEL,
                max_tokens=512,
                messages=[{'role': 'user', 'content': summary_prompt}],
                call_budget=call_budget,
                tracer=tracer,
                trace_name='materialize_summary',
            )
            summary = extract_text(mat_response)
        except Exception:
            logger.debug(
                'Haiku summary for materialization failed — using prefix',
                exc_info=True,
            )

    # Fallback summary if Haiku unavailable or failed
    if not summary.strip():
        summary = content[:500].replace('\n', ' ')

    # Detect document type heuristically
    doc_type = 'unknown'
    content_lower = content[:500].lower()
    if any(kw in content_lower for kw in ('form 990', 'schedule', 'tax return')):
        doc_type = 'tax_document'
    elif any(kw in content_lower for kw in ('.xlsx', 'sheet', 'cell', 'row')):
        doc_type = 'spreadsheet'
    elif any(kw in content_lower for kw in ('<!doctype', '<html', '<div')):
        doc_type = 'html'
    elif any(kw in content_lower for kw in ('pdf', 'page ')):
        doc_type = 'pdf_extract'

    # Write structured JSON file
    materialized = {
        'source_tool': tool_name,
        'round_num': round_num,
        'doc_type': doc_type,
        'content': content,
        'summary': summary.strip(),
    }
    with _Path(file_path).open('w', encoding='utf-8') as f:
        _json_mod.dump(materialized, f, indent=2)

    logger.info(
        'Materialized %s result (%d chars) to %s',
        tool_name,
        len(content),
        file_path,
    )

    return (
        f'[Materialized to file: {file_path}]\n\n'
        f'Summary: {summary.strip()}\n\n'
        'Use python3 to read specific sections from this file if needed.'
    )


# ---------------------------------------------------------------------------
# Tool schema construction
# ---------------------------------------------------------------------------


def _get_tool_cost_tier(name: str) -> str:
    """Return the cost tier for a tool by name."""
    tier = _TOOL_COST_TIERS.get(name)
    if tier:
        return tier
    # MCP tools: classify by name pattern
    lower = name.lower()
    for pattern in _MCP_CHEAP_PATTERNS:
        if lower.startswith(pattern) or f'_{pattern}' in lower:
            return 'cheap'
    for pattern in _MCP_EXPENSIVE_PATTERNS:
        if lower.startswith(pattern) or f'_{pattern}' in lower:
            return 'expensive'
    return 'medium'


def _build_tool_schemas(
    allowed_tools: list[str],
    mcp_tools: list[dict] | None = None,
) -> list[dict]:
    """Return the Anthropic tool schemas for the tools in *allowed_tools*.

    All MCP tools from the catalog are exposed to the agent — the agent
    dynamically decides which tools to call based on schema descriptions.
    Tool descriptions are annotated with cost tiers for cost-aware selection.
    """
    schemas: list[dict] = []
    if ToolName.BASH in allowed_tools:
        schemas.append(bash.TOOL_SCHEMA)
    if ToolName.PYTHON in allowed_tools:
        schemas.append(python_tool.TOOL_SCHEMA)
    if ToolName.EXCEL_INSPECT in allowed_tools:
        from app.services.agent.tools.excel_structure import (
            INSPECT_TOOL_SCHEMA,
            READ_RANGE_TOOL_SCHEMA,
        )

        schemas.append(INSPECT_TOOL_SCHEMA)
        schemas.append(READ_RANGE_TOOL_SCHEMA)
    if ToolName.DOWNLOAD in allowed_tools:
        schemas.append(download.TOOL_SCHEMA)
    if any(t.startswith('file_') for t in allowed_tools):
        schemas.extend(file_tools.ALL_SCHEMAS)
    if ToolName.MCP_CLIENT in allowed_tools and mcp_tools:
        schemas.extend(mcp_client.mcp_tools_to_anthropic_schemas(mcp_tools))
    if ToolName.SPAWN_SUB_AGENT in allowed_tools:
        from app.services.agent.sub_agent import PARALLEL_TOOL_SCHEMA
        from app.services.agent.sub_agent import (
            TOOL_SCHEMA as _sub_agent_schema,  # noqa: N811
        )

        schemas.append(_sub_agent_schema)
        schemas.append(PARALLEL_TOOL_SCHEMA)

    if ToolName.HTTP_CALL in allowed_tools:
        from app.services.agent.tools.http_tool import (
            TOOL_SCHEMA as _HTTP_SCHEMA,
        )

        schemas.append(_HTTP_SCHEMA)

    if ToolName.WEB_SEARCH in allowed_tools:
        from app.services.agent.tools.web_search import (
            TOOL_SCHEMA as _WS_SCHEMA,
        )

        schemas.append(_WS_SCHEMA)

    if ToolName.WEB_FETCH in allowed_tools:
        from app.services.agent.tools.web_fetch import (
            TOOL_SCHEMA as _WF_SCHEMA,
        )

        schemas.append(_WF_SCHEMA)

    if ToolName.SITE_TRAVERSE in allowed_tools:
        from app.services.agent.tools.site_traversal import (
            TOOL_SCHEMA as _ST_SCHEMA,
        )

        schemas.append(_ST_SCHEMA)

    # Always include scratch pad, history search, skill lookup, and HIL.
    # The HIL tool can be guarded by an environment flag, but the schema is
    # safe to expose: if core-api isn't reachable, the dispatch returns an
    # error tool_result and the agent continues without blocking.
    schemas.append(_SCRATCH_PAD_TOOL_SCHEMA)
    schemas.append(_SEARCH_HISTORY_TOOL_SCHEMA)
    schemas.append(_LOOKUP_SKILL_TOOL_SCHEMA)
    schemas.append(_HUMAN_INPUT_TOOL_SCHEMA)

    # Annotate each tool description with its cost tier
    for schema in schemas:
        name = schema.get('name', '')
        tier = _get_tool_cost_tier(name)
        desc = schema.get('description', '')
        if desc and not desc.startswith('[Cost:'):
            schema['description'] = f'[Cost: {tier}] {desc}'

    return schemas


# ---------------------------------------------------------------------------
# Context document formatting
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Evidence recording tool schema
# ---------------------------------------------------------------------------

_EVIDENCE_TOOL_NAME = 'update_evidence'

_EVIDENCE_TOOL_SCHEMA: dict = {
    'name': _EVIDENCE_TOOL_NAME,
    'description': (
        'Record findings or gaps in the evidence ledger. Prefer action="batch" '
        'to record multiple findings in a single call. Also supports single '
        'actions: add_entry, add_gap, add_document_ref.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': ['add_entry', 'add_gap', 'add_document_ref', 'batch'],
                'description': (
                    'add_entry: record an extracted value; '
                    'add_gap: record a missing value; '
                    'add_document_ref: record a document reference'
                ),
            },
            'field_path': {
                'type': 'string',
                'description': (
                    'Dot-delimited path into the output schema this evidence '
                    'populates (e.g. "results.total_value", '
                    '"summary.key_finding"). Required for '
                    'add_entry and add_gap.'
                ),
            },
            'value': {
                'description': 'The extracted value (for add_entry)',
            },
            'source': {
                'type': 'string',
                'description': (
                    'Attribution: document ID, cell reference (e.g. "Sheet1!D15"), '
                    'MCP tool name, or file path'
                ),
            },
            'confidence': {
                'type': 'string',
                'enum': ['high', 'medium', 'low'],
                'description': 'Confidence in the extracted value. Default: high.',
            },
            'description': {
                'type': 'string',
                'description': 'What was searched for (required for add_gap)',
            },
            'queries_tried': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Search queries attempted (for add_gap)',
            },
            'document_ref': {
                'type': 'string',
                'description': 'Document ID or file path (for add_document_ref)',
            },
            'entries': {
                'type': 'array',
                'description': (
                    'For action="batch" only. Array of evidence operations to '
                    'record in a single call. Each item needs its own "action" '
                    '(add_entry/add_gap/add_document_ref) and relevant fields.'
                ),
                'items': {
                    'type': 'object',
                    'required': ['action'],
                    'properties': {
                        'action': {
                            'type': 'string',
                            'enum': ['add_entry', 'add_gap', 'add_document_ref'],
                        },
                        'field_path': {'type': 'string'},
                        'value': {},
                        'source': {'type': 'string'},
                        'confidence': {
                            'type': 'string',
                            'enum': ['high', 'medium', 'low'],
                        },
                        'description': {'type': 'string'},
                        'queries_tried': {
                            'type': 'array',
                            'items': {'type': 'string'},
                        },
                        'document_ref': {'type': 'string'},
                    },
                },
            },
        },
    },
}

# Scratch pad tool — lets the LLM maintain a free-form markdown workspace

_SCRATCH_PAD_TOOL_NAME = 'scratch_pad'

_SCRATCH_PAD_TOOL_SCHEMA: dict = {
    'name': _SCRATCH_PAD_TOOL_NAME,
    'description': (
        'A structured key-value scratch pad with predefined sections. '
        'Sections: "extracted_values" (data found during execution), '
        '"open_questions" (unresolved questions), "current_hypothesis" '
        '(working theory about the answer). You can also create custom sections. '
        'Persists across all re-plan attempts within a task run.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': ['write_section', 'append_section', 'read_section', 'read_all'],
                'description': (
                    'write_section: replace content of a section; '
                    'append_section: add text to a section; '
                    'read_section: return content of a specific section; '
                    'read_all: return all sections'
                ),
            },
            'section': {
                'type': 'string',
                'description': (
                    'Section name. Predefined: "extracted_values", '
                    '"open_questions", "current_hypothesis". '
                    'You can create custom sections by using any name.'
                ),
            },
            'content': {
                'type': 'string',
                'description': (
                    'Content to write or append. For extracted_values, use format: '
                    '"field_name: value (source: document_id)". '
                    'Required for write_section and append_section actions.'
                ),
            },
        },
    },
}

# Search conversation history tool — lets the LLM search prior messages

_SEARCH_HISTORY_TOOL_NAME = 'search_conversation_history'

_SEARCH_HISTORY_TOOL_SCHEMA: dict = {
    'name': _SEARCH_HISTORY_TOOL_NAME,
    'description': (
        'Search across conversation history using keyword matching. '
        'Returns matching messages with context. Use this to find specific '
        'information from earlier tool calls or results without '
        're-executing tools. Especially useful when the conversation has '
        'been truncated to fit the context window.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['query'],
        'properties': {
            'query': {
                'type': 'string',
                'description': (
                    'Keyword or phrase to search for across conversation messages. '
                    'Case-insensitive.'
                ),
            },
            'step_number': {
                'type': 'integer',
                'description': 'Optional: restrict search to a specific step number.',
            },
            'role': {
                'type': 'string',
                'enum': ['user', 'assistant'],
                'description': 'Optional: restrict search to messages from this role.',
            },
            'tool_name': {
                'type': 'string',
                'description': (
                    'Optional: restrict search to tool_use or tool_result blocks '
                    'involving this tool name.'
                ),
            },
            'summarize': {
                'type': 'boolean',
                'description': (
                    'If true, use a fast LLM to summarize the search results '
                    'instead of returning raw matches. Default: false.'
                ),
            },
        },
    },
}

_HUMAN_INPUT_TOOL_NAME = 'request_human_input'

_HUMAN_INPUT_TOOL_SCHEMA: dict = {
    'name': _HUMAN_INPUT_TOOL_NAME,
    'description': (
        '[Cost: free] Pause execution and ask the human user a clarifying '
        'question. Use this ONLY when you genuinely cannot proceed without '
        'user input — e.g. ambiguous intent, missing required parameters, '
        'or before taking a destructive/irreversible action. The agent will '
        'block until the user responds (or the request times out). The '
        'returned tool result contains the user reply verbatim.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['question'],
        'properties': {
            'question': {
                'type': 'string',
                'description': (
                    'Plain-language question to display to the user. Be '
                    'specific about what is needed.'
                ),
            },
            'options': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Optional set of suggested answers the UI can render as '
                    'buttons. The user may still reply freely.'
                ),
            },
            'context': {
                'type': 'string',
                'description': (
                    'Optional short paragraph explaining why the question is '
                    'being asked, shown above the prompt.'
                ),
            },
            'timeout_seconds': {
                'type': 'integer',
                'description': (
                    'Maximum number of seconds to wait for a reply. Default 300.'
                ),
            },
        },
    },
}

_LOOKUP_SKILL_TOOL_NAME = 'lookup_skill'

_LOOKUP_SKILL_TOOL_SCHEMA: dict = {
    'name': _LOOKUP_SKILL_TOOL_NAME,
    'description': (
        'Discover and PIN skill guidance into your system instructions for the '
        'rest of this execution. Use this when you realize mid-task you need '
        'specific methodology — e.g. tracing numbers in Excel, searching '
        'internal documents, drafting response letters. The returned content '
        'becomes part of your persistent instructions (not just a one-time '
        'tool result), so you can reference it in future rounds without '
        'calling this tool again.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['query'],
        'properties': {
            'query': {
                'type': 'string',
                'description': (
                    'Describe what you need guidance on. Examples: '
                    '"tracing a dollar amount through Excel formulas", '
                    '"searching internal document store for tax returns", '
                    '"drafting a formal response letter to a tax notice"'
                ),
            },
        },
    },
}


# ---------------------------------------------------------------------------
# Deterministic evidence extraction
# ---------------------------------------------------------------------------

# No hardcoded field aliases — the output schema is dynamic.
# Evidence extraction accepts any key that contains a dot (explicit field_path)
# or any top-level key as-is (it will become a top-level output field).


def _resolve_schema_type(field_path: str, schema: dict) -> str | None:
    """Walk a JSON Schema to find the declared type for a dot-delimited field path.

    Returns the JSON Schema type string (e.g. 'string', 'integer', 'number',
    'boolean', 'array', 'object') or None if the field isn't declared.
    """
    parts = field_path.replace('[', '.').replace(']', '').split('.')
    current = schema
    for part in parts:
        if not isinstance(current, dict):
            return None
        props = current.get('properties', {})
        if part in props:
            current = props[part]
        else:
            # Try items (array element)
            items = current.get('items', {})
            if isinstance(items, dict) and items.get('properties', {}).get(part):
                current = items['properties'][part]
            else:
                return None
    return current.get('type') if isinstance(current, dict) else None


def _coerce_to_schema_type(value: Any, schema_type: str | None) -> Any:
    """Coerce *value* to match the declared JSON Schema type.

    Best-effort — returns the original value unchanged if coercion fails or
    the schema type is unknown/None.
    """
    if schema_type is None or value is None:
        return value

    _coercions: dict[str, type | None] = {
        'string': str,
        'integer': int,
        'number': float,
    }

    try:
        if schema_type in _coercions:
            target = _coercions[schema_type]
            return value if isinstance(value, target) else target(value)  # type: ignore[arg-type, misc]
        if schema_type == 'boolean' and not isinstance(value, bool):
            if isinstance(value, str):
                return value.lower() in ('true', '1', 'yes')
            return bool(value)
    except (ValueError, TypeError):
        pass
    return value


def _process_evidence_action(
    action_input: dict,
    step_number: int,
    skill: SkillConfig,
    step_ledger_entries: list[EvidenceEntry],
    step_ledger_gaps: list[UnresolvedGap],
) -> tuple[str, bool]:
    """Process a single evidence action dict and mutate the ledger lists.

    Returns ``(result_text, is_error)``.
    """
    action = action_input.get('action', '')
    if action == 'add_entry':
        raw_value = action_input.get('value')
        field_path = action_input.get('field_path', '')
        if skill.output_schema:
            expected_type = _resolve_schema_type(field_path, skill.output_schema)
            raw_value = _coerce_to_schema_type(raw_value, expected_type)
        entry = EvidenceEntry(
            field_path=field_path,
            value=raw_value,
            source=action_input.get('source', 'unknown'),
            step_number=step_number,
            confidence=action_input.get('confidence', 'high'),
        )
        step_ledger_entries.append(entry)
        return f'Evidence recorded: {entry.field_path} = {entry.value!r}', False
    if action == 'add_gap':
        gap = UnresolvedGap(
            field_path=action_input.get('field_path', ''),
            description=action_input.get('description', ''),
            queries_tried=action_input.get('queries_tried', []),
            step_number=step_number,
        )
        step_ledger_gaps.append(gap)
        return f'Gap recorded: {gap.field_path} — {gap.description}', False
    if action == 'add_document_ref':
        ref = action_input.get('document_ref', '')
        step_ledger_entries.append(
            EvidenceEntry(
                field_path='_document_refs',
                value=ref,
                source='agent',
                step_number=step_number,
            )
        )
        return f'Document reference recorded: {ref}', False
    return f'Unknown evidence action: {action}', True


# ---------------------------------------------------------------------------
# JSON helpers
# ---------------------------------------------------------------------------


def _is_valid_json(text: str) -> bool:
    """Return True if *text* (possibly wrapped in markdown fences) is a valid JSON object."""
    cleaned = extract_json_object(text)
    if not cleaned.startswith('{'):
        return False
    try:
        _json_mod.loads(cleaned)
    except (ValueError, TypeError):
        return False
    else:
        return True


# ---------------------------------------------------------------------------
# Output synthesis guard
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Resolved-context preamble for prompts
# ---------------------------------------------------------------------------


def _build_manifest_parts(
    download_manifest: Any,
    python_opened_paths: set[str] | None,
) -> list[str]:
    """Build context parts for the download manifest section."""
    available_lines = []
    opened = python_opened_paths or set()
    for manifest_entry in download_manifest.entries.values():
        size_kb = manifest_entry.size_bytes // 1024
        is_opened = manifest_entry.path in opened
        filename = manifest_entry.filename or manifest_entry.path.rsplit('/', 1)[-1]
        if is_opened:
            available_lines.append(
                f'  - [OPENED] {filename}  '
                f'(doc_id: {manifest_entry.document_id}, already opened — '
                f'do NOT re-open or re-download)'
            )
        else:
            available_lines.append(
                f'  - {manifest_entry.path}  '
                f'({size_kb} KB, doc_id: {manifest_entry.document_id})'
            )

    parts: list[str] = []
    if available_lines:
        parts.append(
            'DOWNLOADED FILES (already on disk — use local path directly, '
            'do NOT call any MCP download-URL tool or re-download):\n'
            + '\n'.join(available_lines)
        )
    return parts


def _format_resolved_context(
    download_manifest: Any | None,
    python_opened_paths: set[str] | None = None,
) -> str:
    """Build an 'ESTABLISHED CONTEXT' preamble for prompts.

    Lists already-downloaded files from the manifest so the LLM
    knows not to re-download them.
    """
    parts: list[str] = []

    # -- Download manifest → available local files ----------------------------
    if download_manifest is not None and getattr(download_manifest, 'entries', None):
        parts.extend(_build_manifest_parts(download_manifest, python_opened_paths))

    if not parts:
        return ''

    return (
        '## ESTABLISHED CONTEXT — READ BEFORE ACTING\n\n'
        'The information below was produced by prior tool calls in this task.\n'
        'Do NOT call any tool to re-read, re-download, re-parse, or re-extract '
        'these values.  Use them directly.\n\n' + '\n\n'.join(parts)
    )


# ---------------------------------------------------------------------------
# Chunk registry helpers (citation enrichment)
# ---------------------------------------------------------------------------


def _index_retrieval_chunks(raw_output: Any, registry: dict[str, dict]) -> None:
    """Extract chunk metadata from retrieval tool results into the registry."""
    try:
        data = (
            _json_mod.loads(raw_output) if isinstance(raw_output, str) else raw_output
        )
        if not isinstance(data, dict):
            return
        for chunk in data.get('chunks', []):
            cid = chunk.get('chunk_id')
            if cid:
                registry[cid] = chunk
    except Exception:
        pass  # best-effort — don't break execution


def _enrich_citations(
    citations: list[str], registry: dict[str, dict]
) -> list[dict[str, Any]]:
    """Map citation source IDs to CitationPayload dicts using the chunk registry."""
    enriched: list[dict[str, Any]] = []
    for source_id in citations:
        chunk = registry.get(source_id)
        if chunk:
            payload: dict[str, Any] = {
                'chunkId': chunk.get('chunk_id', source_id),
            }
            if chunk.get('document_id'):
                payload['documentId'] = chunk['document_id']
            if chunk.get('original_filename'):
                payload['documentName'] = chunk['original_filename']
            if chunk.get('page_number') is not None:
                payload['pageNumber'] = chunk['page_number']
            content = chunk.get('content', '')
            if content:
                payload['snippet'] = content[:500]
            if chunk.get('score') is not None:
                payload['score'] = chunk['score']
            # Pack remaining metadata into the flexible JSON field
            meta: dict[str, Any] = {}
            for key in (
                'section_header',
                'doc_type',
                'tax_year',
                'entity_name',
                'jurisdiction',
                'document_category',
                'filer_code',
                'binder_code',
                'document_number',
                'is_table',
            ):
                val = chunk.get(key)
                if val is not None and val not in {'', 0}:
                    meta[key] = val
            if meta:
                payload['metadata'] = meta
            enriched.append(payload)
        else:
            # URL or untracked chunk — pass through as minimal citation
            enriched.append({'chunkId': source_id})
    return enriched


# ---------------------------------------------------------------------------
# Output capture fallback chain
# ---------------------------------------------------------------------------


def _capture_output_fallback(final_output: Any) -> Any:
    """Return *final_output* if it is a non-empty dict, else ``None``."""
    if isinstance(final_output, dict) and final_output:
        return final_output
    return None


def _build_output_from_scratch_pad(
    scratch_pad: StructuredScratchPad,
) -> dict | None:
    """Attempt to build a valid output dict from scratch pad extracted values.

    Returns a dict with ``output_text`` and ``output_docs`` if the scratch pad
    contains enough data, otherwise ``None``.
    """
    ev_section = scratch_pad.read_section('extracted_values')
    hypothesis = scratch_pad.read_section('current_hypothesis')

    # Need at least some extracted data to build a meaningful output
    if not ev_section and not hypothesis:
        return None

    parts = []
    if hypothesis:
        parts.append(hypothesis.strip())
    if ev_section:
        parts.append(ev_section.strip())

    if not parts:
        return None

    return {
        'output_text': '\n\n'.join(parts),
        'output_docs': [],
    }


def _extract_recent_tool_results(
    messages: list[dict],
    *,
    limit: int = 3,
) -> str:
    """Extract text from the most recent tool_result blocks in messages.

    Returns a concatenated string of the last *limit* tool results.
    """
    results: list[str] = []
    for msg in reversed(messages):
        if len(results) >= limit:
            break
        content = msg.get('content')
        if not isinstance(content, list):
            continue
        for blk in content:
            if len(results) >= limit:
                break
            if isinstance(blk, dict) and blk.get('type') == 'tool_result':
                tc = blk.get('content', '')
                if isinstance(tc, str) and tc.strip():
                    results.append(tc[:1000])
                elif isinstance(tc, list):
                    text_parts = [
                        p.get('text', '')
                        for p in tc
                        if isinstance(p, dict) and p.get('type') == 'text'
                    ]
                    joined = ' '.join(text_parts).strip()
                    if joined:
                        results.append(joined[:1000])
    results.reverse()
    return '\n---\n'.join(results)


def _recover_json_output(  # noqa: PLR0911
    raw_text: Any,
    *,
    output_schema: dict | None = None,
    call_budget: CallBudget | None = None,
    tracer: AgentTracer | None = None,
    scratch_pad: StructuredScratchPad | None = None,
    messages: list[dict] | None = None,
) -> dict | None:
    """Multi-stage JSON output recovery pipeline.

    Stages:
    1. Already a dict — return directly
    2. Parse as raw JSON string
    3. Strip fenced code blocks and parse
    3b. Build output from scratch pad extracted values (if available)
    4. One Haiku LLM call to reformat (last resort, enriched with
       scratch pad summary and recent tool results)

    Returns a non-empty dict or ``None``.
    """
    if isinstance(raw_text, dict) and raw_text:
        return raw_text

    if not isinstance(raw_text, str) or not raw_text.strip():
        # Even with no raw text, try scratch pad extraction
        if scratch_pad is not None and scratch_pad.extracted_values_count() > 0:
            sp_output = _build_output_from_scratch_pad(scratch_pad)
            if sp_output:
                logger.info('Output recovered from scratch pad (no raw text)')
                return sp_output
        return None

    text = raw_text.strip()

    # Stage 2: direct JSON parse
    try:
        parsed = _json_mod.loads(text)
        if isinstance(parsed, dict) and parsed:
            return parsed
    except (ValueError, TypeError):
        pass

    # Stage 3: strip fences and parse
    cleaned = extract_json_object(text)
    try:
        parsed = _json_mod.loads(cleaned)
        if isinstance(parsed, dict) and parsed:
            return parsed
    except (ValueError, TypeError):
        pass

    # Stage 3b: build output from scratch pad extracted values
    if scratch_pad is not None and scratch_pad.extracted_values_count() > 0:
        sp_output = _build_output_from_scratch_pad(scratch_pad)
        if sp_output:
            logger.info('Output recovered from scratch pad extracted values')
            return sp_output

    # Stage 4: LLM reformat (one cheap Haiku call)
    # Enrich input with scratch pad summary and recent tool results
    if call_budget is not None and call_budget.remaining > 0:
        try:
            schema_hint = ''
            if output_schema:
                required = output_schema.get('required', [])
                schema_hint = f'\n\nRequired fields: {required}'

            # Build enriched context for Haiku
            reformat_parts = []
            reformat_parts.append(f'Agent last message:\n{text[:4000]}')

            if scratch_pad is not None:
                sp_compact = scratch_pad.to_compact_summary(max_chars=3000)
                if sp_compact and sp_compact != '(empty)':
                    reformat_parts.append(
                        f'Agent scratch pad (working notes):\n{sp_compact}'
                    )

            if messages:
                recent_tool_results = _extract_recent_tool_results(messages, limit=3)
                if recent_tool_results:
                    reformat_parts.append(
                        f'Recent tool results:\n{recent_tool_results[:3000]}'
                    )

            enriched_input = '\n\n---\n\n'.join(reformat_parts)

            reformat_response = traced_llm_call(
                model=ModelName.HAIKU,
                max_tokens=2048,
                messages=[{'role': 'user', 'content': enriched_input[:8000]}],
                system=system_with_cache(
                    'Extract the structured data from the following agent '
                    'output and return it as a valid JSON object. Use ALL '
                    'available context (agent message, scratch pad notes, '
                    'and tool results) to populate the output fields. '
                    'Return ONLY the JSON object, no commentary.' + schema_hint
                ),
                call_budget=call_budget,
                tracer=tracer,
                trace_name='output-recovery-reformat',
            )

            reformatted = extract_json_object(extract_text(reformat_response))
            try:
                parsed = _json_mod.loads(reformatted)
                if isinstance(parsed, dict) and parsed:
                    logger.info('Output recovered via LLM reformat')
                    return parsed
            except (ValueError, TypeError):
                pass
        except Exception:
            logger.warning('LLM output recovery failed', exc_info=True)

    return None


# ---------------------------------------------------------------------------
# Streaming LLM call helper
# ---------------------------------------------------------------------------


# Throttle: only push at most one content_delta per N text deltas to avoid
# hammering core-api when the model emits many tiny tokens.
_CONTENT_DELTA_FLUSH_CHARS = 32


def _stream_llm_call(  # noqa: PLR0915
    *,
    model: str,
    max_tokens: int,
    system: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    messages: list[dict[str, Any]],
    task: TaskRequest,
) -> Any:
    """Call ``client.messages.stream`` and forward events to core-api.

    Returns the same ``Message`` object the non-streaming ``create`` call
    would return so the rest of the executor pipeline (block iteration,
    tool dispatch, etc.) is unchanged.

    Streaming events forwarded to core-api:

    * ``thinking``       — emitted once at stream start
    * ``content_delta``  — emitted for batches of streamed text
    * ``tool_use``       — emitted when the model commits to a tool call
    """
    core_api = get_core_api_client()
    agent_task_id = task.agent_task_id
    auth_token = task.auth_token

    # Signal that the model has started thinking — useful for UI feedback
    # while the cached prefix is being processed.
    core_api.push_stream_event(agent_task_id, auth_token, 'thinking', {'model': model})

    text_buffer: list[str] = []
    text_buffer_len = 0
    reasoning_buffer: list[str] = []
    reasoning_buffer_len = 0

    def _flush_text() -> None:
        nonlocal text_buffer_len
        if not text_buffer:
            return
        chunk = ''.join(text_buffer)
        text_buffer.clear()
        text_buffer_len = 0
        core_api.push_stream_event(
            agent_task_id, auth_token, 'content_delta', {'text': chunk}
        )

    def _flush_reasoning() -> None:
        nonlocal reasoning_buffer_len
        if not reasoning_buffer:
            return
        chunk = ''.join(reasoning_buffer)
        reasoning_buffer.clear()
        reasoning_buffer_len = 0
        core_api.push_stream_event(
            agent_task_id, auth_token, 'reasoning', {'text': chunk}
        )

    with get_client().messages.stream(
        model=model,
        max_tokens=max_tokens,
        system=system,
        tools=tools,
        messages=messages,
    ) as stream:
        for event in stream:
            etype = getattr(event, 'type', None)

            if etype == 'content_block_start':
                # If a tool_use block is opening, push a tool_use event so
                # the UI can render the tool name immediately.  Tool input
                # arguments stream as input_json deltas — we forward only
                # the tool name + id here; final args are visible in the
                # done event submitted at task end.
                block = getattr(event, 'content_block', None)
                if block is not None and getattr(block, 'type', None) == 'tool_use':
                    # Flush any pending text before announcing a tool call
                    _flush_text()
                    core_api.push_stream_event(
                        agent_task_id,
                        auth_token,
                        'tool_use',
                        {
                            'tool_name': getattr(block, 'name', None),
                            'tool_use_id': getattr(block, 'id', None),
                        },
                    )

            elif etype == 'content_block_delta':
                delta = getattr(event, 'delta', None)
                if delta is None:
                    continue
                dtype = getattr(delta, 'type', None)
                if dtype == 'text_delta':
                    text = getattr(delta, 'text', '') or ''
                    if text:
                        # Flushing reasoning before visible text keeps the
                        # event order coherent for the UI.
                        _flush_reasoning()
                        text_buffer.append(text)
                        text_buffer_len += len(text)
                        if text_buffer_len >= _CONTENT_DELTA_FLUSH_CHARS:
                            _flush_text()
                elif dtype == 'thinking_delta':
                    # Extended-thinking deltas — forward as 'reasoning' events
                    # so the UI can render the model's internal monologue
                    # alongside the visible output.
                    rtext = getattr(delta, 'thinking', '') or ''
                    if rtext:
                        _flush_text()
                        reasoning_buffer.append(rtext)
                        reasoning_buffer_len += len(rtext)
                        if reasoning_buffer_len >= _CONTENT_DELTA_FLUSH_CHARS:
                            _flush_reasoning()
                # input_json_delta is intentionally not forwarded — the final
                # values are present in the completed Message returned below.

            elif etype == 'content_block_stop':
                # End of a block — make sure any buffered text/reasoning
                # is delivered before the next block starts.
                _flush_text()
                _flush_reasoning()

        # Make sure any trailing buffered text/reasoning is sent.
        _flush_text()
        _flush_reasoning()

        # get_final_message() returns the same Message structure that
        # messages.create() would have produced, so the caller can keep
        # using `response.content`, `response.stop_reason`, etc.
        return stream.get_final_message()


# ---------------------------------------------------------------------------
# Public API — Autonomous single-loop execution
# ---------------------------------------------------------------------------


def execute(  # noqa: PLR0915
    plan: PlanOutput,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    download_manifest: Any | None = None,
    scratch_pad: StructuredScratchPad | None = None,
    workspace_dir: str | None = None,
    evaluator_feedback: str | None = None,
) -> tuple[Any, bool, bool]:
    """Execute the plan autonomously in a single continuous conversation.

    The agent receives the plan text and task context, then runs tool calls
    in a loop until it decides it's done (produces a text response with no
    tool calls), budget is exceeded, or a replanning trigger fires.

    Returns ``(final_output, budget_exceeded, replan_requested)``.
    """
    budget: ExecutionBudget = skill.execution_budget
    budget_exceeded = False
    replan_requested = False
    step_number = 1  # single execution — always step 1

    # Chunk registry: maps chunk_id → full chunk metadata dict.
    # Populated when MCP retrieval tools return results so we can
    # enrich citations with document metadata before submission.
    _chunk_registry: dict[str, dict] = {}

    # ---- Resolve execution limits from PlanOutput --------------------------
    max_tool_rounds = plan.budget.max_tool_rounds
    execution_timeout = plan.budget.timeout_seconds
    max_mcp_calls = plan.budget.max_mcp_calls
    context_budget = plan.budget.context_budget_chars
    tool_result_limit = plan.budget.tool_result_limit
    execute_max_tokens = plan.budget.execute_max_tokens
    reasoning_summary_limit = 8_000  # default

    checkpoint_interval = _CHECKPOINT_INTERVAL
    error_cb_threshold = _ERROR_CIRCUIT_BREAKER_THRESHOLD

    tool_schemas = _build_tool_schemas(skill.allowed_tools, mcp_tools)
    _async_get_tools, _async_create_tools = _build_async_pairs(mcp_tools)

    # ---- Build system prompt ------------------------------------------------
    system = skill.instructions
    # Pre-compute cached system blocks — the static portion is identical
    # across all loop iterations so we cache it once and append dynamic
    # suffixes (pinned skills, budget warning) as separate uncached blocks.
    system += _COST_AWARENESS_PROMPT
    _static_system_blocks = system_with_cache(system)

    # ---- Build initial user message -----------------------------------------
    user_parts: list[str] = []

    # Resolved context preamble (FIRST so LLM sees it before anything else)
    python_opened_paths: set[str] = set()
    resolved_ctx = _format_resolved_context(
        download_manifest, python_opened_paths=python_opened_paths
    )
    if resolved_ctx:
        user_parts.append(resolved_ctx)

    # Conversation history for multi-turn chat (pop so it doesn't appear
    # in the raw "Input context:" dump later).  The planner already saw
    # the full history — only send the last 2 turns to the executor to
    # reduce input tokens while preserving immediate context.
    conv_history = task.input_context.pop('conversation_history', None)
    if conv_history:
        recent_turns = conv_history[-2:]
        history_parts = [
            '## Prior Conversation (recent)\n\n'
            'This task is part of an ongoing conversation. '
            'Below are the most recent prior turns for context:\n'
        ]
        for turn in recent_turns:
            history_parts.append(
                f'**User:** {turn["prompt"]}\n\n**Assistant:** {turn["response"]}'
            )
        user_parts.append('\n\n---\n\n'.join(history_parts))

    # Plan text (or plan-as-you-go instruction)
    if plan.plan_text:
        user_parts.append(
            '## Execution Plan\n\n'
            'Follow this strategy to complete the task. Use your judgment on '
            'what tools to call and when. When you have gathered all needed '
            'information, produce the final output as a JSON object.\n\n'
            + plan.plan_text
        )
    else:
        user_parts.append(
            '## Task Execution\n\n'
            'Analyze the task below and plan your approach. As your FIRST '
            'action, briefly outline your strategy (what tools to use, what '
            'information to gather, and how to produce the final output). '
            'Then execute that strategy.\n\n'
            'When you have gathered all needed information, produce the '
            'final output as a JSON object.'
        )

    # Task description and context
    user_parts.append(
        f'Task description: {task.input_context.get("task_description", "")}\n'
        f'Input context: {task.input_context}'
    )

    # Context resource IDs for the agent to resolve via MCP tools
    resource_id_text = _format_resource_ids(task.input_context)
    if resource_id_text:
        user_parts.append(resource_id_text)

    # Scratch pad
    if scratch_pad is not None:
        sp_summary = scratch_pad.to_summary()
        if sp_summary and sp_summary != '(scratch pad is empty)':
            user_parts.append(
                '## Scratch Pad\n\n'
                'Your working notes from prior attempts:\n\n' + sp_summary
            )

    # Evaluator feedback for retry with same plan
    if evaluator_feedback:
        ev_count = 0
        if scratch_pad is not None:
            ev_count = scratch_pad.extracted_values_count()
        user_parts.append(
            '## RETRY ATTEMPT — FOCUS ON EVALUATOR FEEDBACK\n\n'
            '**This is a retry attempt.** You already have data in your '
            f'scratch pad ({ev_count} extracted values). Review the '
            'evaluator feedback below and address the specific issues.\n\n'
            f'Evaluator feedback:\n{evaluator_feedback}'
        )
    elif prior_attempt_output is not None:
        sp_count = scratch_pad.extracted_values_count() if scratch_pad else 0
        user_parts.append(
            '## RETRY ATTEMPT — SKIP RESEARCH\n\n'
            '**This is a retry attempt.** You already have substantial data '
            f'from the prior attempt ({sp_count} extracted values). '
            'Do NOT repeat research.\n\n'
            'Proceed DIRECTLY to assembling and emitting your final JSON output '
            'using the scratch pad as your data source.'
        )

    # Output schema requirement
    if skill.output_schema:
        import json

        user_parts.append(
            '## Output requirement\n\n'
            'When you have gathered all needed information, your FINAL text '
            'response MUST be a valid JSON object matching the required output '
            'schema. Do NOT output prose, commentary, or partial results — '
            'output ONLY the JSON object. Write it directly as your message '
            'text — do NOT use python3 or bash to construct it.\n\n'
            f'Required schema:\n```json\n{json.dumps(skill.output_schema, indent=2)}\n```'
        )

    # First user message uses block format with cache_control so the
    # system prompt + tools + initial context form a stable cached prefix.
    messages: list[dict[str, Any]] = [
        {
            'role': 'user',
            'content': [
                {
                    'type': 'text',
                    'text': '\n\n'.join(user_parts),
                    'cache_control': {'type': 'ephemeral'},
                }
            ],
        }
    ]

    # ---- Execution state ----------------------------------------------------
    final_output: Any = None
    last_tool_output: Any = None
    _seen_tool_calls: dict[str, Any] = {}
    _mcp_calls = 0
    # Legacy evidence accumulators — kept because the update_evidence tool
    # handler still references them; data is discarded at end of loop.
    step_ledger_entries: list = []
    step_ledger_gaps: list = []
    sub_agent_counter: dict = {'count': 0}
    python_call_cache: dict[str, Any] = {}
    download_call_cache: dict[str, Any] = {}
    _last_checkpointed_count = 0  # tracks JSONL incremental append progress
    _last_nudge_rounds: dict[str, int] = {}  # nudge_type → last round fired
    _pinned_skills: list[str] = []  # skills discovered mid-run via lookup_skill
    _cheap_calls_used = 0  # cost-aware budget tracking
    _expensive_calls_used = 0
    _sufficiency_bounces = 0  # sufficiency gate rejection count

    # Pre-load skills from planner's skill_load_order (PlanOutput only)
    if plan.skill_load_order:
        from app.services.agent.skills import load_folder as _load_folder

        for skill_ref in plan.skill_load_order:
            parts = skill_ref.split('/', 1)
            folder = parts[0]
            selected = [parts[1]] if len(parts) > 1 else None
            try:
                content = _load_folder(
                    folder,
                    all_skills=(selected is None),
                    selected_skills=selected,
                )
                if content:
                    _pinned_skills.append(content)
                    logger.info(
                        'Pre-loaded skill from plan: %s (%d chars)',
                        skill_ref,
                        len(content),
                    )
            except Exception:
                logger.warning('Failed to pre-load skill: %s', skill_ref, exc_info=True)

    _async_poll_counts: dict[str, int] = {}  # "get_tool:id" → poll count
    _async_create_rounds: dict[str, int] = {}  # async resource "id" → round created

    # Circuit breaker state (Feature 1)
    _tool_error_streak: dict[str, list[str]] = {}  # tool → consecutive identical errors
    _disabled_tools: set[str] = set()
    _disabled_this_round: set[str] = set()  # tools disabled during current round

    # Stagnation detector state — driven by ProgressTracker
    _consecutive_unproductive = 0
    progress_tracker = ProgressTracker()
    if scratch_pad is not None:
        scratch_pad.set_progress_tracker(progress_tracker)

    # Replan trigger state
    _replan_fire_counts: dict[str, int] = {}

    exec_model = skill.resolve_model('execute')
    deadline = time.monotonic() + execution_timeout

    try:
        for round_num in range(max_tool_rounds):
            if time.monotonic() > deadline:
                logger.warning(
                    'Execution exceeded wall-clock timeout (%.0fs) — returning partial result',
                    execution_timeout,
                )
                break

            # Reset per-round state
            _disabled_this_round.clear()

            # ---- Plan step injection (with optional plan amendment) -----
            if (
                round_num > 0
                and round_num % _PLAN_ALIGNMENT_INTERVAL == 0
                and plan.plan_text
            ):
                phase_text = None
                # Attempt lightweight plan amendment if budget allows
                if len(plan.amendments) < _MAX_PLAN_AMENDMENTS:
                    phase_text = _maybe_amend_plan(
                        plan,
                        scratch_pad,
                        round_num,
                        max_tool_rounds,
                        call_budget,
                        tracer,
                    )
                if phase_text is None:
                    phase_text = _extract_plan_phase(
                        plan.plan_text, round_num, max_tool_rounds
                    )
                if phase_text:
                    # Replace the previous plan alignment message instead of
                    # accumulating them — saves context window tokens.
                    _alignment_content = (
                        f'[Plan alignment check — round {round_num + 1}/'
                        f'{max_tool_rounds}]\n{phase_text}'
                    )
                    _replaced = False
                    for _i in range(len(messages) - 1, 0, -1):
                        _mc = messages[_i].get('content', '')
                        if isinstance(_mc, str) and _mc.startswith(
                            '[Plan alignment check'
                        ):
                            messages[_i] = {
                                'role': 'user',
                                'content': _alignment_content,
                            }
                            _replaced = True
                            break
                    if not _replaced:
                        messages.append({'role': 'user', 'content': _alignment_content})

            # ---- Progressive tool result compression -------------------------
            # Compress large tool results from old rounds BEFORE measuring
            # context size.  Full content remains in JSONL checkpoints and
            # is recoverable via search_conversation_history.
            _compress_old_tool_results(messages, round_num, keep_recent=5)

            # ---- Context window management ----------------------------------
            # Proactive truncation: trim at 40% of budget to avoid sending
            # ever-growing message histories on every API call.  The hard
            # limit at 100% is a safety net.
            msg_size = sum(len(_json_mod.dumps(m, default=str)) for m in messages)
            soft_threshold = int(context_budget * 0.6)
            if msg_size > soft_threshold:
                # Save full conversation before truncating
                if workspace_dir:
                    try:
                        _last_checkpointed_count = _save_step_conversation(
                            workspace_dir,
                            step_number,
                            'autonomous-execution',
                            messages,
                            last_saved_count=_last_checkpointed_count,
                        )
                    except Exception:
                        logger.warning(
                            'Failed to save conversation before truncation',
                            exc_info=True,
                        )
                # Target: keep messages at ~40% of budget after trim
                target_budget = int(context_budget * 0.4)
                messages, _ = _truncate_conversation_messages(messages, target_budget)
                # Inject truncation notice after the first user message
                # (only if not already present from a prior truncation)
                has_truncation_notice = any(
                    isinstance(m.get('content'), str)
                    and 'Earlier conversation was truncated' in m['content']
                    for m in messages[1:3]
                )
                if len(messages) > 1 and not has_truncation_notice:
                    messages.insert(
                        1,
                        {
                            'role': 'user',
                            'content': (
                                'NOTE: Earlier conversation was truncated to fit the '
                                'context window. Use the search_conversation_history '
                                'tool to look up prior tool results if needed.'
                            ),
                        },
                    )

            # ---- Build system blocks (cached static — never changes) --------
            # Dynamic content (pinned skills, budget warnings) is injected as
            # user messages instead of system blocks to keep the
            # system + tools prefix stable for prompt caching.
            system_blocks: list[dict[str, Any]] = list(_static_system_blocks)

            dynamic_parts: list[str] = []
            if _pinned_skills:
                dynamic_parts.append(
                    '# Discovered Skills (pinned mid-execution)\n\n'
                    + '\n\n---\n\n'.join(_pinned_skills)
                )
            if call_budget is not None and call_budget.at_warning_threshold:
                _cheap_remaining = plan.budget.cheap_call_budget - _cheap_calls_used
                _expensive_remaining = (
                    plan.budget.expensive_call_budget - _expensive_calls_used
                )
                dynamic_parts.append(
                    f'BUDGET WARNING: You have {call_budget.remaining} LLM calls '
                    f'remaining (cheap tools: {_cheap_remaining}, expensive tools: '
                    f'{_expensive_remaining}). Produce output with available information '
                    'rather than performing additional searches. Set '
                    'requires_human_review: true for any gaps.'
                )
            if dynamic_parts:
                _dynamic_msg = '\n\n'.join(dynamic_parts)
                # Replace or append a dynamic-context user message so it
                # doesn't accumulate across rounds.
                _dyn_tag = '[Dynamic context]'
                _dyn_replaced = False
                for _i in range(len(messages) - 1, 0, -1):
                    _mc = messages[_i].get('content', '')
                    if isinstance(_mc, str) and _mc.startswith(_dyn_tag):
                        messages[_i] = {
                            'role': 'user',
                            'content': f'{_dyn_tag}\n{_dynamic_msg}',
                        }
                        _dyn_replaced = True
                        break
                if not _dyn_replaced:
                    messages.append(
                        {'role': 'user', 'content': f'{_dyn_tag}\n{_dynamic_msg}'}
                    )

            # ---- LLM call ---------------------------------------------------
            # When the task requested streaming AND the agent task is wired
            # to core-api, use messages.stream() and forward incremental
            # content_delta / tool_use events to the core-api SSE endpoint.
            # Otherwise fall back to a single non-streaming create() call.
            # Sub-agent invocations are excluded so they don't push events
            # under their parent's agent_task_id.
            _streaming_enabled = bool(
                getattr(task, 'streaming', True)
                and task.agent_task_id
                and task.auth_token
                and not task.input_context.get('is_sub_agent')
                and get_core_api_client().is_configured
            )

            if _streaming_enabled:
                response = _stream_llm_call(
                    model=exec_model,
                    max_tokens=execute_max_tokens,
                    system=system_blocks,
                    tools=tool_schemas,
                    messages=messages,
                    task=task,
                )
            else:
                response = get_client().messages.create(
                    model=exec_model,
                    max_tokens=execute_max_tokens,
                    system=system_blocks,
                    tools=tool_schemas,
                    messages=messages,
                )

            if call_budget is not None:
                call_budget.consume()

            tracer.llm_call(
                model=exec_model,
                prompt=messages,
                response=[b.model_dump() for b in response.content],
                name='execute',
                parent=parent_span,
                usage=response.usage,
            )

            # ---- Truncation guard -------------------------------------------
            # When the LLM hits max_tokens mid-generation, tool_use blocks may
            # have empty or partial input.  Detect this and feed an error back
            # so the agent can retry with shorter output.
            if response.stop_reason == 'max_tokens':
                logger.warning(
                    'LLM response truncated (stop_reason=max_tokens) at round %d',
                    round_num + 1,
                )
                # Check for any tool_use blocks with empty input — these are
                # the truncated ones that would silently fail.
                _has_broken_tool_calls = any(
                    block.type == 'tool_use' and not block.input
                    for block in response.content
                )
                if _has_broken_tool_calls:
                    # Append the (truncated) assistant response so the
                    # conversation stays valid, then inject a user-side
                    # error message and let the agent retry.
                    messages.append(
                        {
                            'role': 'assistant',
                            'content': [b.model_dump() for b in response.content],
                        }
                    )
                    # Build tool_result stubs for every tool_use block so the
                    # API contract is satisfied (each tool_use needs a result).
                    _trunc_results: list[dict] = [
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                'ERROR: Your previous response was truncated '
                                '(hit output token limit) and this tool call '
                                'had empty input. Break your work into smaller '
                                'steps — e.g. call update_evidence with '
                                'individual findings instead of generating a '
                                'large code block.'
                            ),
                            'is_error': True,
                        }
                        for block in response.content
                        if block.type == 'tool_use'
                    ]
                    messages.append({'role': 'user', 'content': _trunc_results})
                    continue

            # ---- Process response blocks ------------------------------------
            tool_results: list[dict] = []
            tool_calls_summary: list[dict] = []
            has_tool_use = False
            _pending_mcp: list[tuple[Any, str]] = []

            for block in response.content:
                if block.type == 'tool_use':
                    has_tool_use = True

                    # --- Circuit breaker: skip disabled tools ---
                    if block.name in _disabled_tools:
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    f'TOOL_DISABLED: `{block.name}` has been disabled '
                                    f'after {error_cb_threshold} consecutive identical '
                                    'errors. This tool will not be called again in '
                                    'this execution. Use alternative tools or produce '
                                    'output with available data.'
                                ),
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'BLOCKED: circuit breaker',
                            }
                        )
                        continue

                    # --- Evidence recording tool (handled locally) ---
                    if block.name == _EVIDENCE_TOOL_NAME:
                        action = block.input.get('action')
                        if action == 'batch':
                            batch_items = block.input.get('entries', [])
                            results: list[str] = []
                            for item_input in batch_items:
                                result_text, _ = _process_evidence_action(
                                    item_input,
                                    step_number,
                                    skill,
                                    step_ledger_entries,
                                    step_ledger_gaps,
                                )
                                results.append(result_text)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'Batch: {len(batch_items)} operations recorded.\n'
                                        + '\n'.join(results)
                                    ),
                                }
                            )
                        else:
                            result_text, is_err = _process_evidence_action(
                                block.input,
                                step_number,
                                skill,
                                step_ledger_entries,
                                step_ledger_gaps,
                            )
                            result_dict: dict[str, Any] = {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': result_text,
                            }
                            if is_err:
                                result_dict['is_error'] = True
                            tool_results.append(result_dict)
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'{action}: {block.input.get("field_path", block.input.get("document_ref", ""))}',
                            }
                        )
                        continue

                    # --- Scratch pad tool (handled locally) ---
                    if block.name == _SCRATCH_PAD_TOOL_NAME:
                        sp_action = block.input.get('action')
                        sp_section = block.input.get('section', '')
                        sp_content = block.input.get('content', '')

                        if sp_action == 'write_section' and scratch_pad is not None:
                            scratch_pad.write_section(sp_section, sp_content, round_num)
                            result_text = f'Section "{sp_section}" written ({len(sp_content)} chars).'
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'result': result_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': result_text,
                                }
                            )

                        elif sp_action == 'append_section' and scratch_pad is not None:
                            scratch_pad.append_section(
                                sp_section, sp_content, round_num
                            )
                            total = len(scratch_pad.read_section(sp_section))
                            result_text = (
                                f'Appended to "{sp_section}" ({total} chars total).'
                            )
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'result': result_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': result_text,
                                }
                            )

                        elif sp_action == 'read_section':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.read_section(sp_section)
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'content': sp_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': sp_text
                                    or f'(section "{sp_section}" is empty)',
                                }
                            )

                        elif sp_action == 'read_all':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.to_summary()
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'content': sp_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': sp_text or '(scratch pad is empty)',
                                }
                            )

                        # Legacy compatibility: support old write/append/read actions
                        elif sp_action == 'write' and scratch_pad is not None:
                            scratch_pad.write_section(
                                'current_hypothesis', sp_content, round_num
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Written ({len(sp_content)} chars).',
                                }
                            )
                        elif sp_action == 'append' and scratch_pad is not None:
                            scratch_pad.append_section(
                                'current_hypothesis', sp_content, round_num
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Appended ({len(sp_content)} chars).',
                                }
                            )
                        elif sp_action == 'read':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.to_summary()
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': sp_text or '(scratch pad is empty)',
                                }
                            )

                        else:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Unknown scratch_pad action: {sp_action}',
                                    'is_error': True,
                                }
                            )

                        tool_calls_summary.append(
                            {'tool': block.name, 'result': f'{sp_action}: {sp_section}'}
                        )
                        continue

                    # --- Conversation history search tool (handled locally) ---
                    if block.name == _SEARCH_HISTORY_TOOL_NAME:
                        if workspace_dir:
                            search_result = _search_conversation_history(
                                workspace_dir=workspace_dir,
                                query=block.input.get('query', ''),
                                step_number=block.input.get('step_number'),
                                role=block.input.get('role'),
                                tool_name=block.input.get('tool_name'),
                                summarize=block.input.get('summarize', False),
                                call_budget=call_budget,
                                tracer=tracer,
                            )
                        else:
                            search_result = (
                                'Conversation history storage is not available.'
                            )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': search_result,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': search_result[:200],
                            }
                        )
                        continue

                    # --- Skill lookup tool (handled locally — pins to system prompt) ---
                    if block.name == _LOOKUP_SKILL_TOOL_NAME:
                        from app.services.agent.skills import (
                            lookup_skill as _lookup_skill,
                        )

                        _lq = block.input.get('query', '')
                        _skill_content = _lookup_skill(_lq)
                        tracer.tool_call(
                            tool=_LOOKUP_SKILL_TOOL_NAME,
                            inputs=block.input,
                            output={'content': _skill_content[:500]},
                            parent=parent_span,
                        )
                        if _skill_content:
                            # Pin discovered skill into system prompt for future rounds
                            _pinned_skills.append(_skill_content)
                            _pin_msg = (
                                f'Skill pinned to your instructions ({len(_skill_content)} chars). '
                                'This guidance is now part of your system prompt and will '
                                'persist for the rest of this execution — you do not need to '
                                'call lookup_skill for this topic again.'
                            )
                            logger.info(
                                'Pinned skill to system prompt: query=%r, %d chars',
                                _lq[:80],
                                len(_skill_content),
                            )
                        else:
                            _pin_msg = 'No matching skill found.'
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _pin_msg,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'pinned: {_lq[:100]}'
                                if _skill_content
                                else f'not found: {_lq[:100]}',
                            }
                        )
                        continue

                    # --- Human-In-the-Loop tool (handled locally, BLOCKING) ---
                    # Pauses the executor until the user replies via the
                    # core-api HIL endpoints (or the timeout elapses). The
                    # actual SSE broadcast to the user is handled by core-api;
                    # the agent only sees the final reply.
                    if block.name == _HUMAN_INPUT_TOOL_NAME:
                        _hil_question = block.input.get('question', '')
                        _hil_options = block.input.get('options') or None
                        _hil_context = block.input.get('context') or None
                        _hil_timeout = block.input.get('timeout_seconds') or 300

                        _hil_metadata: dict | None = None
                        if _hil_context:
                            _hil_metadata = {'context': _hil_context}

                        # Sub-agents can't safely block on a user reply because
                        # they share the parent's agent_task_id; surface a clear
                        # error so the LLM falls back to producing a partial.
                        if (
                            not task.agent_task_id
                            or not task.auth_token
                            or task.input_context.get('is_sub_agent')
                            or not get_core_api_client().is_configured
                        ):
                            _hil_msg = (
                                'HIL_UNAVAILABLE: human_input is not available '
                                'in this run (sub-agent or core-api not '
                                'configured). Proceed with available '
                                'information and record any gaps.'
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': _hil_msg,
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'BLOCKED: HIL unavailable',
                                }
                            )
                            continue

                        try:
                            _hil_result = get_core_api_client().request_human_input(
                                agent_task_id=task.agent_task_id,
                                auth_token=task.auth_token,
                                question=_hil_question,
                                options=_hil_options,
                                metadata=_hil_metadata,
                                timeout_seconds=float(_hil_timeout),
                            )
                        except Exception as _hil_exc:
                            logger.warning(
                                'HIL request failed for task %s: %s',
                                task.task_id,
                                _hil_exc,
                                exc_info=True,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'HIL_ERROR: {_hil_exc}',
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {'tool': block.name, 'result': 'HIL_ERROR'}
                            )
                            continue

                        _hil_status = _hil_result.get('status')
                        if _hil_status == 'resolved':
                            _hil_reply = _hil_result.get('response', '')
                            _hil_text = (
                                f'USER_REPLY: {_hil_reply}'
                                if _hil_reply
                                else 'USER_REPLY: (empty)'
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': _hil_text,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'reply: {_hil_reply[:120]}',
                                }
                            )
                        elif _hil_status == 'timeout':
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        'HIL_TIMEOUT: The user did not respond '
                                        'within the requested window. Proceed with '
                                        'sensible defaults or return a partial '
                                        'result describing what is missing.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'TIMEOUT',
                                }
                            )
                        else:
                            _hil_err = _hil_result.get('error', 'unknown')
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'HIL_ERROR: {_hil_err}',
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'ERROR: {_hil_err}',
                                }
                            )

                        tracer.tool_call(
                            tool=_HUMAN_INPUT_TOOL_NAME,
                            inputs=block.input,
                            output={'status': _hil_status},
                            parent=parent_span,
                        )
                        continue

                    # --- Sub-agent budget guard ---
                    if block.name in (
                        ToolName.SPAWN_SUB_AGENT,
                        ToolName.SPAWN_SUB_AGENTS,
                    ):
                        _agent_count = 1
                        if block.name == ToolName.SPAWN_SUB_AGENTS:
                            _agent_count = len(block.input.get('agents', []))
                        if (
                            sub_agent_counter['count'] + _agent_count
                            > budget.max_sub_agents
                        ):
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'ERROR: max_sub_agents limit ({budget.max_sub_agents}) '
                                        'exceeded. Set requires_human_review: true in your output '
                                        'and return a partial result.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'ERROR: max_sub_agents limit exceeded',
                                }
                            )
                            continue
                        sub_agent_counter['count'] += _agent_count

                    # --- Per-execution MCP call safety net ---
                    if mcp_client.is_mcp_tool(block.name):
                        _mcp_calls += 1
                        if _mcp_calls > max_mcp_calls:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'MCP CALL LIMIT: You have made {max_mcp_calls} '
                                        'MCP calls. Proceed with the information '
                                        'you already have. Set requires_human_review: true for '
                                        'any gaps.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'BLOCKED: MCP call limit exceeded',
                                }
                            )
                            continue

                    # --- Duplicate tool call detection ---
                    _call_key = f'{block.name}:{_json_mod.dumps(block.input, sort_keys=True, default=str)}'
                    if _call_key in _seen_tool_calls:
                        cached = _seen_tool_calls[_call_key]
                        logger.info(
                            'Returning cached result for duplicate %s call',
                            block.name,
                        )
                        output_str = str(cached)
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    '[Cached — this exact tool call was already executed. '
                                    'Using the previous result.]\n\n'
                                    + _summarize_large_output(
                                        output_str, tool_result_limit
                                    )
                                ),
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'[cached] {_summarize_large_output(output_str, reasoning_summary_limit)}',
                            }
                        )
                        continue

                    # --- Dispatch: defer MCP tools for parallel batching ---
                    if mcp_client.is_mcp_tool(block.name):
                        # Manifest intercept: skip download-URL fetch for cached docs
                        if download_manifest is not None:
                            _mcp_inner = mcp_client.strip_mcp_prefix(block.name)
                            if any(
                                p in _mcp_inner for p in _DOWNLOAD_URL_TOOL_PATTERNS
                            ):
                                _doc_id_val = (
                                    block.input.get('document_id')
                                    or block.input.get('documentId')
                                    or block.input.get('id')
                                )
                                if _doc_id_val:
                                    from pathlib import Path as _Path_m

                                    _manifest_hit = download_manifest.get(_doc_id_val)
                                    if _manifest_hit is None:
                                        for _em in download_manifest.entries.values():
                                            if (
                                                _em.document_id == _doc_id_val
                                                and _Path_m(_em.path).exists()
                                            ):
                                                _manifest_hit = _em
                                                break
                                    if (
                                        _manifest_hit is not None
                                        and _Path_m(_manifest_hit.path).exists()
                                    ):
                                        logger.info(
                                            'Manifest intercept for %s (doc_id=%s) → %s',
                                            block.name,
                                            _doc_id_val,
                                            _manifest_hit.path,
                                        )
                                        _intercept_content = (
                                            f'File already available at {_manifest_hit.path!r}. '
                                            f'The document was downloaded previously.\n'
                                            f'path: {_manifest_hit.path}\n'
                                            f'filename: {_manifest_hit.filename}\n'
                                            f'size_bytes: {_manifest_hit.size_bytes}\n'
                                            f'Do NOT call download_file — '
                                            f'use the path above directly.'
                                        )
                                        tool_results.append(
                                            {
                                                'type': 'tool_result',
                                                'tool_use_id': block.id,
                                                'content': _intercept_content,
                                            }
                                        )
                                        tool_calls_summary.append(
                                            {
                                                'tool': block.name,
                                                'result': f'[manifest-intercept] {_manifest_hit.path}',
                                            }
                                        )
                                        _mcp_calls -= (
                                            1  # intercept; call never happened
                                        )
                                        continue
                        # --- Async poll limiter ---
                        _mcp_inner_name = mcp_client.strip_mcp_prefix(block.name)
                        if _mcp_inner_name in _async_get_tools:
                            _poll_id = _extract_async_id(block.input)
                            if _poll_id:
                                _poll_key = f'{_mcp_inner_name}:{_poll_id}'
                                _poll_count = _async_poll_counts.get(_poll_key, 0)
                                _create_round = _async_create_rounds.get(_poll_id)

                                # Block if polling in the same round as creation
                                if (
                                    _create_round is not None
                                    and _create_round == round_num
                                ):
                                    tool_results.append(
                                        {
                                            'type': 'tool_result',
                                            'tool_use_id': block.id,
                                            'content': (
                                                'TOO EARLY: The async operation was just created this '
                                                'round. Do at least one other useful tool call before '
                                                'polling. The operation needs time to complete.'
                                            ),
                                            'is_error': True,
                                        }
                                    )
                                    tool_calls_summary.append(
                                        {
                                            'tool': block.name,
                                            'result': 'BLOCKED: poll too early (same round as create)',
                                        }
                                    )
                                    _mcp_calls -= 1
                                    continue

                                # Block after max polls
                                if _poll_count >= _ASYNC_MAX_POLLS:
                                    tool_results.append(
                                        {
                                            'type': 'tool_result',
                                            'tool_use_id': block.id,
                                            'content': (
                                                f'STOP POLLING: You have already polled '
                                                f'{_mcp_inner_name} for ID {_poll_id} '
                                                f'{_poll_count} times. The result is not '
                                                f'available. Record a gap via update_evidence '
                                                f'and move on to the next phase of your plan.'
                                            ),
                                            'is_error': True,
                                        }
                                    )
                                    tool_calls_summary.append(
                                        {
                                            'tool': block.name,
                                            'result': f'BLOCKED: max polls ({_poll_count}) for {_poll_id}',
                                        }
                                    )
                                    _mcp_calls -= 1
                                    continue

                                _async_poll_counts[_poll_key] = _poll_count + 1

                        _pending_mcp.append((block, _call_key))
                        continue

                    # --- Download cache check ---
                    if (
                        block.name == ToolName.DOWNLOAD
                        and _call_key in download_call_cache
                    ):
                        logger.info('download_file cache hit')
                        output = download_call_cache[_call_key]
                        _seen_tool_calls[_call_key] = output
                        last_tool_output = output
                        output_str = str(output)
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    '[Cache hit — identical download_file call '
                                    'already ran]\n\n'
                                    + _summarize_large_output(
                                        output_str, tool_result_limit
                                    )
                                ),
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': _summarize_large_output(
                                    output_str, reasoning_summary_limit
                                ),
                            }
                        )
                        continue

                    # --- Python cache check ---
                    if block.name == ToolName.PYTHON:
                        _py_code = block.input.get('code', '') or block.input.get(
                            'script', ''
                        )
                        _py_hash = _hashlib.sha256(_py_code.encode()).hexdigest()
                        if _py_hash in python_call_cache:
                            logger.info('python3 cache hit')
                            output = python_call_cache[_py_hash]
                            _seen_tool_calls[_call_key] = output
                            last_tool_output = output
                            output_str = str(output)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        '[Cache hit — identical script already ran]\n\n'
                                        + _summarize_large_output(
                                            output_str, tool_result_limit
                                        )
                                    ),
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': _summarize_large_output(
                                        output_str, reasoning_summary_limit
                                    ),
                                }
                            )
                            continue

                    # --- Dispatch non-MCP tools immediately (sequential) ---
                    try:
                        # Build sub-agent context for dispatch
                        from app.services.agent.sub_agent import (
                            slice_budget as _slice_budget,
                        )

                        _sub_ctx: dict[str, Any] = {
                            'budget_slice': _slice_budget(
                                plan.budget,
                                fraction=0.3,
                                remaining_rounds=max_tool_rounds - round_num,
                            ),
                            'parent_budget': plan.budget,
                            'remaining_rounds': max_tool_rounds - round_num,
                            'scratch_pad': scratch_pad,
                            'eval_criteria': plan.eval_criteria,
                        }

                        with tracer.tool_span(
                            block.name, block.input, parent=parent_span
                        ) as _ts:
                            output = _dispatch_tool(
                                block.name,
                                block.input,
                                task=task,
                                mcp_tools=mcp_tools,
                                download_manifest=download_manifest,
                                _dispatch_ctx=_sub_ctx,
                            )
                            _ts.set_output(output)

                        # Don't cache empty results — allows retry/polling
                        if not _is_empty_tool_output(output):
                            _seen_tool_calls[_call_key] = output
                        _tool_error_streak.pop(block.name, None)

                        # Emit progress events
                        progress_tracker.record_event(
                            'tool_result_processed',
                            round_num,
                            detail=block.name,
                        )

                        # Store result in download cache
                        if block.name == ToolName.DOWNLOAD:
                            download_call_cache[_call_key] = output
                            progress_tracker.record_event(
                                'document_identified',
                                round_num,
                                detail=block.input.get('filename', ''),
                            )

                        # Store result in python cache
                        if block.name == ToolName.PYTHON:
                            _py_code = block.input.get('code', '') or block.input.get(
                                'script', ''
                            )
                            python_call_cache[
                                _hashlib.sha256(_py_code.encode()).hexdigest()
                            ] = output

                        # Track which manifest files this python3 call opened
                        if (
                            block.name == ToolName.PYTHON
                            and isinstance(output, dict)
                            and output.get('exit_code', 1) == 0
                            and download_manifest is not None
                        ):
                            _py_code = block.input.get('code', '') or block.input.get(
                                'script', ''
                            )
                            for _me in download_manifest.entries.values():
                                if _me.path in _py_code:
                                    python_opened_paths.add(_me.path)

                        last_tool_output = output
                        output_str = str(output)

                        # Materialize large results to workspace files
                        if (
                            workspace_dir
                            and len(output_str) > _MATERIALIZATION_THRESHOLD
                            and block.name
                            not in (
                                _SCRATCH_PAD_TOOL_NAME,
                                _SEARCH_HISTORY_TOOL_NAME,
                            )
                        ):
                            result_content = _materialize_tool_result(
                                content=output_str,
                                tool_name=block.name,
                                round_num=round_num,
                                workspace_dir=workspace_dir,
                                call_budget=call_budget,
                                tracer=tracer,
                            )
                        else:
                            result_content = _summarize_large_output(
                                output_str, tool_result_limit
                            )
                            if len(output_str) > tool_result_limit:
                                result_content = (
                                    f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                                    f'showing first {tool_result_limit:,}]\n'
                                    + result_content
                                )

                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': result_content,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': _summarize_large_output(
                                    output_str, reasoning_summary_limit
                                ),
                            }
                        )
                    except Exception as exc:
                        tracer.tool_call(
                            tool=block.name,
                            inputs=block.input,
                            output=None,
                            error=str(exc),
                            parent=parent_span,
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': f'ERROR: {exc}',
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'ERROR: {exc}',
                            }
                        )
                        # Circuit breaker: track consecutive identical errors
                        _err_msg = str(exc)
                        _err_class = _classify_error(_err_msg)
                        if _err_class == 'transient':
                            logger.info(
                                'Transient error for %s — not counting toward '
                                'circuit breaker: %s',
                                block.name,
                                _err_msg[:200],
                            )
                        else:
                            _streak = _tool_error_streak.get(block.name, [])
                            if _streak and _streak[-1] == _err_msg:
                                _streak.append(_err_msg)
                            else:
                                _streak = [_err_msg]
                            _tool_error_streak[block.name] = _streak
                            if len(_streak) >= error_cb_threshold:
                                _disabled_tools.add(block.name)
                                logger.warning(
                                    'Circuit breaker tripped for %s after %d '
                                    'identical persistent errors: %s',
                                    block.name,
                                    len(_streak),
                                    _err_msg[:200],
                                )

                elif block.type == 'text':
                    final_output = block.text

            # --- Flush deferred MCP batch (parallel dispatch) ---
            if _pending_mcp:
                has_tool_use = True
                batch_calls = [(blk.name, blk.input, blk.id) for blk, _ in _pending_mcp]
                batch_keys = {blk.id: ck for blk, ck in _pending_mcp}
                batch_blocks = {blk.id: blk for blk, _ in _pending_mcp}

                batch_results = _dispatch_mcp_batch_sync(
                    batch_calls,
                    task=task,
                    mcp_tools=mcp_tools,
                    download_manifest=download_manifest,
                )

                for block_id, raw_output, err in batch_results:
                    blk = batch_blocks[block_id]
                    ck = batch_keys[block_id]

                    if err is not None:
                        tracer.tool_call(
                            tool=blk.name,
                            inputs=blk.input,
                            output=None,
                            error=str(err),
                            parent=parent_span,
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block_id,
                                'content': (
                                    f'MCP_SKIPPED: Tool {blk.name} failed '
                                    f'({err}). Proceeding with available info.'
                                ),
                                'is_error': False,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': blk.name,
                                'result': f'SKIPPED_MCP: {err}',
                            }
                        )
                        # Circuit breaker: track consecutive identical MCP errors
                        _err_msg_mcp = str(err)
                        _err_class_mcp = _classify_error(_err_msg_mcp)
                        if _err_class_mcp == 'transient':
                            logger.info(
                                'Transient MCP error for %s — not counting '
                                'toward circuit breaker: %s',
                                blk.name,
                                _err_msg_mcp[:200],
                            )
                        else:
                            _streak_mcp = _tool_error_streak.get(blk.name, [])
                            if _streak_mcp and _streak_mcp[-1] == _err_msg_mcp:
                                _streak_mcp.append(_err_msg_mcp)
                            else:
                                _streak_mcp = [_err_msg_mcp]
                            _tool_error_streak[blk.name] = _streak_mcp
                            if len(_streak_mcp) >= error_cb_threshold:
                                _disabled_tools.add(blk.name)
                                logger.warning(
                                    'Circuit breaker tripped for MCP tool %s after '
                                    '%d identical persistent errors: %s',
                                    blk.name,
                                    len(_streak_mcp),
                                    _err_msg_mcp[:200],
                                )
                        continue

                    # Post-dispatch processing: caching
                    output = raw_output

                    # Index retrieval chunks for citation enrichment
                    _inner_name = mcp_client.strip_mcp_prefix(blk.name)
                    if _inner_name in (
                        'retrieve_internal',
                        'retrieve_external',
                    ):
                        _index_retrieval_chunks(output, _chunk_registry)

                    tracer.tool_call(
                        tool=blk.name,
                        inputs=blk.input,
                        output=output,
                        parent=parent_span,
                    )

                    # Don't cache empty MCP results — allows retry/polling
                    if not _is_empty_tool_output(output):
                        _seen_tool_calls[ck] = output
                    progress_tracker.record_event(
                        'tool_result_processed',
                        round_num,
                        detail=blk.name,
                    )
                    _tool_error_streak.pop(blk.name, None)
                    # Track async creation IDs for poll limiting
                    _batch_inner = mcp_client.strip_mcp_prefix(blk.name)
                    if _batch_inner in _async_create_tools and isinstance(
                        output, dict | str
                    ):
                        _created_id = None
                        if isinstance(output, dict):
                            _created_id = _extract_async_id(output) or output.get('id')
                        elif isinstance(output, str):
                            # Try to extract ID from string response
                            import re as _re_async

                            _id_match = _re_async.search(
                                r'["\']?(?:id|conversationId)["\']?\s*[:=]\s*["\']?([a-zA-Z0-9_-]+)',
                                output,
                            )
                            if _id_match:
                                _created_id = _id_match.group(1)
                        if _created_id:
                            _async_create_rounds[str(_created_id)] = round_num
                    last_tool_output = output
                    output_str = str(output)

                    # Materialize large MCP results to workspace files
                    if workspace_dir and len(output_str) > _MATERIALIZATION_THRESHOLD:
                        result_content = _materialize_tool_result(
                            content=output_str,
                            tool_name=blk.name,
                            round_num=round_num,
                            workspace_dir=workspace_dir,
                            call_budget=call_budget,
                            tracer=tracer,
                        )
                    else:
                        result_content = _summarize_large_output(
                            output_str, tool_result_limit
                        )
                        if len(output_str) > tool_result_limit:
                            result_content = (
                                f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                                f'showing first {tool_result_limit:,}]\n'
                                + result_content
                            )
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block_id,
                            'content': result_content,
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': blk.name,
                            'result': _summarize_large_output(
                                output_str, reasoning_summary_limit
                            ),
                        }
                    )

                _pending_mcp.clear()

            if not has_tool_use:
                # Sufficiency gate: reject premature exit if output is incomplete
                _insufficiency = _check_sufficiency(
                    scratch_pad,
                    plan,
                    final_output,
                    _sufficiency_bounces,
                )
                if _insufficiency:
                    _sufficiency_bounces += 1
                    logger.info(
                        'Sufficiency gate rejected premature exit at round %d',
                        round_num + 1,
                    )
                    messages.append(
                        {
                            'role': 'assistant',
                            'content': [b.model_dump() for b in response.content],
                        }
                    )
                    messages.append({'role': 'user', 'content': _insufficiency})
                    continue
                break

            # Feed tool results back into conversation
            messages.append(
                {
                    'role': 'assistant',
                    'content': [b.model_dump() for b in response.content],
                }
            )
            messages.append({'role': 'user', 'content': tool_results})

            # Broadcast tool_result events so the UI sees progressive output
            # mirroring the assistant ↔ tool ping-pong. We only stream when
            # the task is configured for live streaming (skip sub-agents and
            # offline runs to avoid noise / mis-attribution).
            if (
                getattr(task, 'streaming', True)
                and task.agent_task_id
                and task.auth_token
                and not task.input_context.get('is_sub_agent')
                and get_core_api_client().is_configured
            ):
                _stream_client = get_core_api_client()
                for _tr in tool_results:
                    if not isinstance(_tr, dict):
                        continue
                    _content = _tr.get('content', '')
                    if isinstance(_content, list):
                        # Anthropic content blocks — flatten to text
                        _content = ''.join(
                            (b.get('text', '') if isinstance(b, dict) else str(b))
                            for b in _content
                        )
                    _content_str = str(_content)
                    _preview = _content_str[:1200]
                    _truncated = len(_content_str) > len(_preview)
                    try:
                        _stream_client.push_stream_event(
                            task.agent_task_id,
                            task.auth_token,
                            'tool_result',
                            {
                                'tool_use_id': _tr.get('tool_use_id'),
                                'is_error': bool(_tr.get('is_error')),
                                'content_preview': _preview,
                                'truncated': _truncated,
                                'round': round_num + 1,
                            },
                        )
                    except Exception:
                        # Best-effort — never let a streaming failure abort
                        # the executor.
                        logger.debug(
                            'Failed to push tool_result event',
                            exc_info=True,
                        )

            # ---- Mid-execution nudge detection ------------------------------
            nudge_msg = None

            # Priority 0: Disabled-tool notification (one-time, no cooldown)
            if _disabled_this_round:
                _unknown_tools_str = ', '.join(sorted(_disabled_this_round))
                nudge_msg = (
                    f'TOOL ERROR: The following tools have been permanently '
                    f'disabled due to repeated errors: {_unknown_tools_str}. '
                    f'Do NOT retry these tools. Continue your task using '
                    f'available tools or record the gap and move on.'
                )

            # Consolidated progress nudge (idle stagnation OR sparse midpoint)
            if nudge_msg is None and (
                _last_nudge_rounds.get('progress', -_NUDGE_COOLDOWN) + _NUDGE_COOLDOWN
                <= round_num
            ):
                nudge_msg = _detect_progress_nudge(
                    round_num,
                    max_tool_rounds,
                    final_output,
                    _consecutive_unproductive,
                    _NUDGE_IDLE_ROUNDS,
                    time_remaining=deadline - time.monotonic(),
                )
                if nudge_msg:
                    _last_nudge_rounds['progress'] = round_num

            if nudge_msg:
                logger.info(
                    'Injecting nudge at round %d: %s',
                    round_num + 1,
                    nudge_msg[:100],
                )
                messages.append({'role': 'user', 'content': nudge_msg})

            # ---- Progress tracking (feeds the progress nudge detector) -----
            _made_progress = (
                progress_tracker.has_progress_since(round_num - 1)
                or final_output is not None
            )
            if _made_progress:
                _consecutive_unproductive = 0
            else:
                _consecutive_unproductive += 1

            # ---- Periodic scratch pad validation ---
            if scratch_pad is not None and (round_num + 1) % 5 == 0:
                sp_warnings = scratch_pad.validate_sections()
                for w in sp_warnings:
                    logger.info('Scratch pad validation: %s', w)

            # ---- Mid-execution checkpoint ---
            if (
                scratch_pad is not None
                and plan.checkpoint_interval > 0
                and round_num > 0
                and (round_num + 1) % plan.checkpoint_interval == 0
            ):
                from app.services.agent.checkpoint_evaluator import run_checkpoint

                _checkpoint = run_checkpoint(
                    task,
                    plan,
                    scratch_pad,
                    round_num,
                    max_tool_rounds,
                    call_budget,
                    tracer,
                )
                if _checkpoint and not _checkpoint.on_track:
                    _concerns = (
                        '; '.join(_checkpoint.concerns)
                        if _checkpoint.concerns
                        else 'trajectory unclear'
                    )
                    _suggestion = _checkpoint.suggestion or 'Reassess your approach.'
                    messages.append(
                        {
                            'role': 'user',
                            'content': (
                                f'CHECKPOINT (round {round_num + 1}/{max_tool_rounds}): '
                                f'Concerns: {_concerns}. Suggestion: {_suggestion}'
                            ),
                        }
                    )

            # ---- Replan trigger checking ---
            if plan.replan_triggers:
                fired_id = _check_replan_triggers(
                    plan.replan_triggers,
                    round_num,
                    scratch_pad if scratch_pad is not None else None,
                    messages,
                    _replan_fire_counts,
                )
                if fired_id:
                    logger.info(
                        'Replan trigger %s fired at round %d',
                        fired_id,
                        round_num + 1,
                    )
                    replan_requested = True
                    break

            # Periodic checkpoint
            if (round_num + 1) % checkpoint_interval == 0 and workspace_dir:
                try:
                    _last_checkpointed_count = _save_step_conversation(
                        workspace_dir,
                        step_number,
                        'autonomous-execution',
                        messages,
                        last_saved_count=_last_checkpointed_count,
                    )
                except Exception:
                    logger.warning(
                        'Failed to checkpoint conversation at round %d',
                        round_num + 1,
                        exc_info=True,
                    )

        # ---- Save final conversation ----------------------------------------
        if workspace_dir:
            try:
                _last_checkpointed_count = _save_step_conversation(
                    workspace_dir,
                    step_number,
                    'autonomous-execution',
                    messages,
                    last_saved_count=_last_checkpointed_count,
                )
            except Exception:
                logger.warning('Failed to save final conversation', exc_info=True)

        # ---- Capture self-generated plan for auditability -------------------
        # When no pre-plan was provided, extract the agent's strategy from
        # its first text response so TaskResult.plan is populated.
        if not plan.plan_text and messages:
            for _plan_msg in messages:
                if _plan_msg.get('role') != 'assistant':
                    continue
                _plan_content = _plan_msg.get('content', [])
                if isinstance(_plan_content, list):
                    for _plan_blk in _plan_content:
                        if (
                            isinstance(_plan_blk, dict)
                            and _plan_blk.get('type') == 'text'
                        ):
                            plan.plan_text = _plan_blk.get('text', '')[:2000]
                            break
                elif isinstance(_plan_content, str):
                    plan.plan_text = _plan_content[:2000]
                if plan.plan_text:
                    break

        # ---- Result extraction: prefer tool output over LLM narrative -------
        if final_output is None and last_tool_output is not None:
            final_output = str(last_tool_output)
        elif last_tool_output is not None:
            final_text = str(final_output) if final_output else ''
            if not _is_valid_json(final_text):
                tool_str = str(last_tool_output)
                if _is_valid_json(tool_str):
                    final_output = tool_str

        # Parse JSON strings into dicts
        if isinstance(final_output, str) and _is_valid_json(final_output):
            import contextlib

            with contextlib.suppress(ValueError, TypeError):
                final_output = _json_mod.loads(extract_json_object(final_output))

        # ---- Critique-revise cycle -------------------------------------------
        # Run a generate→critique→revise cycle on the output before evaluation.
        if (
            isinstance(final_output, dict)
            and call_budget is not None
            and call_budget.remaining >= 3  # noqa: PLR2004
        ):
            from app.services.agent.output_refiner import critique_and_revise

            final_output = critique_and_revise(
                final_output,
                task,
                plan,
                scratch_pad,
                call_budget,
                tracer,
            )

        # ---- Citation normalization ------------------------------------------
        # Convert verbose (source: chunk ...) refs to [N] markers + citations array.
        if isinstance(final_output, dict):
            from app.services.agent.validator import normalize_citations

            final_output = normalize_citations(final_output)

        # ---- Citation enrichment ---------------------------------------------
        # Attach structured CitationPayload dicts using metadata collected from
        # retrieval tool results during execution.
        if isinstance(final_output, dict) and _chunk_registry:
            raw_citations = final_output.get('citations', [])
            if raw_citations:
                final_output['_citations_payload'] = _enrich_citations(
                    raw_citations, _chunk_registry
                )

        # ---- Disabled-submission-tool fallback --------------------------------
        # If a tool with "submit" in its name was disabled (e.g. circuit-broken
        # or non-existent), the agent's intended output is in the tool_use input
        # args.  Capture it before the generic fallback.
        if not isinstance(final_output, dict) and _disabled_tools:
            for _msg in reversed(messages):
                if _msg.get('role') != 'assistant':
                    continue
                _content = _msg.get('content', [])
                if not isinstance(_content, list):
                    continue
                for _blk in reversed(_content):
                    _blk_dict = (
                        _blk
                        if isinstance(_blk, dict)
                        else (_blk.model_dump() if hasattr(_blk, 'model_dump') else {})
                    )
                    if _blk_dict.get('type') != 'tool_use':
                        continue
                    _blk_name = _blk_dict.get('name', '')
                    if _blk_name not in _disabled_tools:
                        continue
                    if 'submit' not in _blk_name.lower():
                        continue
                    _inp = _blk_dict.get('input', {})
                    if isinstance(_inp, dict) and _inp:
                        for _key in ('response', 'output', 'result', 'data'):
                            _candidate = _inp.get(_key)
                            if isinstance(_candidate, dict) and _candidate:
                                logger.info(
                                    'Output captured from disabled submission tool %s arg (%s)',
                                    _blk_name,
                                    _key,
                                )
                                final_output = _candidate
                                break
                        if isinstance(final_output, dict):
                            break
                        # Fall back: treat full input as output if it has substance
                        _min_submit_fields = 2
                        if len(_inp) > _min_submit_fields:
                            logger.info(
                                'Output captured from disabled submission tool %s full input',
                                _blk_name,
                            )
                            final_output = _inp
                            break
                if isinstance(final_output, dict):
                    break

        # ---- Output capture (multi-stage recovery) ---------------------------
        if not isinstance(final_output, dict):
            recovered = _recover_json_output(
                final_output,
                output_schema=skill.output_schema,
                call_budget=call_budget,
                tracer=tracer,
                scratch_pad=scratch_pad,
                messages=messages,
            )
            if recovered is not None:
                logger.info('Output recovered from non-dict final output')
                final_output = recovered
            else:
                logger.warning(
                    'Output contract violated: agent did not produce a valid '
                    'JSON dict and all recovery attempts failed'
                )
                budget_exceeded = True

    except BudgetExhaustedError:
        logger.warning('LLM call budget exhausted during execution')
        budget_exceeded = True

    # Budget exceeded: return intermediary message with scratch pad state
    if budget_exceeded and final_output is None and scratch_pad is not None:
        final_output = {
            'output_text': 'Budget exceeded. Partial progress in scratch pad.',
            'output_docs': [],
            '_scratch_pad_state': scratch_pad.read_all(),
            '_partial': True,
        }

    return final_output, budget_exceeded, replan_requested
