"""Executor context helpers — progress nudges, plan alignment, conversation
management, and resolved-context formatting.

Extracted from the monolithic ``executor.py`` to keep concerns separated.
"""

from __future__ import annotations

import json as _json_mod
import logging
import re
from typing import Any

from .constants import _COMPRESS_THRESHOLD

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Progress nudge
# ---------------------------------------------------------------------------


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


def _extract_plan_phase(plan_text: str, round_num: int, max_rounds: int) -> str:
    """Extract the relevant phase of the plan for the current round.

    Splits plan by bullet points or paragraphs and estimates which
    section corresponds to the current progress.
    """
    if not plan_text:
        return ''

    # Split by bullet points, numbered items, or double newlines
    sections = re.split(r'\n(?=[-*\u2022\d]\.?\s)', plan_text)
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
# Conversation truncation
# ---------------------------------------------------------------------------


def _truncate_first_message(first_msg: dict, budget: int) -> dict:
    """Truncate the first message to fit within *budget* characters.

    Handles both string and list-of-blocks content formats.  For list
    content (e.g. ``[{"type": "text", "text": "...", "cache_control": ...}]``),
    the ``text`` field of the first text block is trimmed.
    """
    truncated = dict(first_msg)
    content = truncated.get('content', '')
    target = max(budget - 200, 1000)  # leave room for the truncation marker

    if isinstance(content, str):
        if len(content) > target:
            truncated['content'] = content[:target] + '\n... [truncated]'
    elif isinstance(content, list):
        # Find the first text block and truncate its text field.
        new_blocks: list = []
        _truncated_one = False
        for blk in content:
            if (
                not _truncated_one
                and isinstance(blk, dict)
                and blk.get('type') == 'text'
                and isinstance(blk.get('text'), str)
                and len(blk['text']) > target
            ):
                new_blocks.append(
                    {**blk, 'text': blk['text'][:target] + '\n... [truncated]'}
                )
                _truncated_one = True
            else:
                new_blocks.append(blk)
        truncated['content'] = new_blocks

    return truncated


def _truncate_conversation_messages(
    messages: list[dict],
    budget: int,
) -> tuple[list[dict], int, list[list[dict]]]:
    """Truncate messages to fit within a character budget.

    Strategy:
    - ALWAYS keep the first user message (the step instruction).
    - ALWAYS keep the most recent round (latest tool results) — dropping
      it causes context-reset loops where the model never sees its own
      tool results and repeats the same calls indefinitely.
    - Group remaining messages into rounds (assistant + following user).
    - Keep most-recent complete rounds that fit.
    - Cutting at round boundaries avoids orphaned tool_use/tool_result pairs.

    Returns ``(truncated_messages, chars_used, dropped_rounds)`` where
    *dropped_rounds* is a list of message-groups that were evicted.
    """
    if not messages:
        return [], 0, []

    first_msg = messages[0]
    first_len = len(_json_mod.dumps(first_msg, default=str))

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

    # No conversation history — nothing to truncate.
    if not rounds:
        if first_len >= budget:
            return [_truncate_first_message(first_msg, budget)], budget, []
        return [first_msg], first_len, []

    # Always reserve space for the last round — it contains the most
    # recent tool results the model needs to continue coherently.
    last_round = rounds[-1]
    last_round_len = sum(len(_json_mod.dumps(m, default=str)) for m in last_round)
    older_rounds = rounds[:-1]

    # Compute remaining budget after first message + last round.
    remaining_budget = budget - first_len - last_round_len

    # If even first_msg + last_round exceeds the budget, truncate the
    # first message but ALWAYS keep the last round.
    if remaining_budget < 0:
        # Shrink first message to make room for the last round.  Reserve
        # at least half the budget for the last round.
        first_budget = max(budget - last_round_len, budget // 2)
        truncated_first = _truncate_first_message(first_msg, first_budget)
        chars_used = len(_json_mod.dumps(truncated_first, default=str)) + last_round_len
        result = [truncated_first]
        result.extend(last_round)
        return result, chars_used, older_rounds

    # Fill from most-recent older rounds that fit.
    kept_rounds: list[list[dict]] = []
    for rnd in reversed(older_rounds):
        rnd_len = sum(len(_json_mod.dumps(m, default=str)) for m in rnd)
        if rnd_len <= remaining_budget:
            kept_rounds.append(rnd)
            remaining_budget -= rnd_len
        else:
            break

    kept_rounds.reverse()

    # Dropped rounds are older rounds not in the kept set.
    kept_count = len(kept_rounds)
    dropped_rounds = (
        older_rounds[: len(older_rounds) - kept_count]
        if kept_count < len(older_rounds)
        else []
    )

    result = [first_msg]
    for rnd in kept_rounds:
        result.extend(rnd)
    result.extend(last_round)

    chars_used = budget - remaining_budget
    return result, chars_used, dropped_rounds


# ---------------------------------------------------------------------------
# Eviction stub generation
# ---------------------------------------------------------------------------


def _build_eviction_stubs(dropped_rounds: list[list[dict]]) -> str:
    """Build a summary of evicted tool_use blocks with recovery hints.

    Each stub records: tool name, compact arg summary, and a recovery
    strategy.  For retrieval tools, the stub directs the agent to use
    scratch pad extracted_values (where retrieved data was already
    captured) instead of looping on ``search_conversation_history``.
    """
    # Import here to avoid circular deps
    from .constants import _RETRIEVAL_TOOL_NAMES

    # Also match MCP-prefixed retrieval tools (e.g. mcp_retrieve_internal)
    _retrieval_prefixes = tuple(f'mcp_{n}' for n in _RETRIEVAL_TOOL_NAMES)
    _retrieval_names = _RETRIEVAL_TOOL_NAMES | frozenset(_retrieval_prefixes)

    stubs: list[str] = []
    for rnd in dropped_rounds:
        for msg in rnd:
            if msg.get('role') != 'assistant':
                continue
            content = msg.get('content', [])
            if not isinstance(content, list):
                continue
            for blk in content:
                if not isinstance(blk, dict) or blk.get('type') != 'tool_use':
                    continue
                name = blk.get('name', '?')
                inputs = blk.get('input', {})
                # Compact arg summary: first 3 non-empty values, no hardcoded keys
                arg_parts: list[str] = []
                for k, v in list(inputs.items())[:5]:
                    if v is not None and v not in ('', {}):
                        v_str = str(v)[:60]
                        arg_parts.append(f'{k}={v_str}')
                    if len(arg_parts) >= 3:  # noqa: PLR2004
                        break
                args_str = ', '.join(arg_parts) or '...'

                # Retrieval and content tools: data was auto-captured to
                # scratch pad — direct agent there instead of search loop.
                # Navigation tools: metadata in navigation_metadata section.
                # Other tools: allow search as fallback.
                if name in _retrieval_names:
                    stubs.append(
                        f'  - {name}({args_str}) — result evicted. '
                        f'Data was auto-saved to scratch pad '
                        f'extracted_values. Call '
                        f'scratch_pad(action="read_section", '
                        f'section="extracted_values") to access it.'
                    )
                else:
                    stubs.append(
                        f'  - {name}({args_str}) — result evicted. '
                        f'Check scratch_pad(action="read_section", '
                        f'section="extracted_values") first. '
                        f'If not there, re-call the tool directly.'
                    )
    return '\n'.join(stubs)


# ---------------------------------------------------------------------------
# Old tool-result compression
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# Download manifest context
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


# ---------------------------------------------------------------------------
# Resolved-context preamble for prompts
# ---------------------------------------------------------------------------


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
