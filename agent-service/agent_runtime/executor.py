from __future__ import annotations

import datetime as _datetime
import hashlib as _hashlib
import json as _json_mod
import logging
import re
import time
from collections import Counter as _Counter
from pathlib import Path as _Path
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.tools import bash, download, file_tools, mcp_client, python_tool
from agent_runtime.tools.dedup import find_similar as _find_similar_dedup
from agent_runtime.tools.docling_utils import extract_docling_text, is_docling_json
from shared.constants import ToolName
from shared.types import (
    AgentPlan,
    BudgetExhaustedError,
    CallBudget,
    EvidenceEntry,
    EvidenceLedger,
    ExecutionBudget,
    ScratchPad,
    SkillConfig,
    StepResult,
    TaskRequest,
    UnresolvedGap,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

# ---------------------------------------------------------------------------
# Execution constants
# ---------------------------------------------------------------------------

_MAX_TOOL_ROUNDS = 35
_CHECKPOINT_INTERVAL = 5  # save conversation every N rounds
_CONTEXT_WINDOW_CHAR_BUDGET = 150_000  # truncate when messages exceed this
_EXECUTION_TIMEOUT_SECONDS = 600  # 10-minute wall-clock timeout

_MAX_MCP_CALLS = 30  # total MCP calls per execution
_MAX_QUERY_TOOL_CALLS = 10  # max MCP calls with a text query field per execution
_EXECUTE_MAX_TOKENS = 16_384  # output tokens per LLM call in executor

# Conversation history persistence
_CONVERSATION_HISTORY_SUBDIR = 'conversations'
_CONVERSATION_CHAR_BUDGET = 50_000
_SEARCH_MAX_RESULTS = 20
_SEARCH_CONTEXT_CHARS = 500

# Tool result size limits
_TOOL_RESULT_LIMIT = 100_000
_REASONING_SUMMARY_LIMIT = 8_000
_PRIOR_ATTEMPT_TRUNCATE_LEN = 6_000
_SYNTHESIS_CONTENT_TRUNCATE = (
    1_000  # max chars per message content in synthesis snippets
)


# ---------------------------------------------------------------------------
# Near-duplicate query detection helpers
# ---------------------------------------------------------------------------

_BASE_QUERY_FIELD_NAMES = {
    'message',
    'query',
    'prompt',
    'question',
    'text',
    'search_query',
}


def _get_query_fields(
    skill: SkillConfig,
    mcp_tools: list[dict] | None = None,
) -> set[str]:
    """Build the dynamic set of query field names.

    Sources:
    1. Base set (static)
    2. ``primary_input`` from skill config tool declarations
    3. MCP schema introspection (string params with query/search/message in name)
    """
    fields = set(_BASE_QUERY_FIELD_NAMES)

    # Skill config tool declarations
    for tool_decl in skill.frontmatter.tools:
        if tool_decl.primary_input:
            fields.add(tool_decl.primary_input)

    # MCP schema introspection
    if mcp_tools:
        _query_hints = ('query', 'search', 'message', 'prompt', 'question')
        for tool in mcp_tools:
            schema = tool.get('input_schema') or tool.get('inputSchema') or {}
            props = schema.get('properties', {})
            for param_name, param_def in props.items():
                if param_def.get('type') == 'string' and any(
                    h in param_name.lower() for h in _query_hints
                ):
                    fields.add(param_name)

    return fields


# Inner MCP tool name substrings that indicate a "fetch download URL" call.
# When the requested document is already in the download manifest with a
# valid file on disk, these calls are intercepted and a synthetic result
# is returned so the LLM never issues a redundant download_file call.
_DOWNLOAD_URL_TOOL_PATTERNS = ('download_url',)

_JACCARD_THRESHOLD = 0.7


def _tokenize_query(
    inputs: dict,
    query_fields: set[str] | None = None,
) -> set[str] | None:
    """Extract and tokenize the query string from conversation/search tool inputs.

    Returns a set of lowercase tokens, or None if no query field found.
    """
    fields = query_fields or _BASE_QUERY_FIELD_NAMES
    for field in fields:
        val = inputs.get(field)
        if val and isinstance(val, str):
            return set(val.lower().split())
    return None


def _find_similar_query(
    token_set: set[str],
    seen: dict[frozenset[str], Any],
    *,
    mode: str = 'moderate',
) -> Any | None:
    """Find a previously-seen query with similarity above threshold.

    Delegates to the dedup module which supports configurable modes.
    Returns the cached result if a similar query exists, otherwise None.
    """
    return _find_similar_dedup(token_set, seen, mode=mode)


# ---------------------------------------------------------------------------
# Mid-execution nudge detection
# ---------------------------------------------------------------------------

_NUDGE_OUTPUT_THRESHOLD = 15  # rounds without structured output → nudge
_NUDGE_REPETITION_WINDOW = 4  # look-back window for repetition detection
_NUDGE_REPETITION_COUNT = 3  # N identical tool names in window → nudge
_NUDGE_COOLDOWN = 3  # minimum rounds between same nudge type
_MIN_EVIDENCE_FOR_PLAN_NUDGE = 3  # populated fields needed to suppress plan reminder
_PLAN_NUDGE_TRUNCATE_LEN = 500  # max chars of plan text in nudge message


def _detect_output_nudge(
    round_num: int,
    final_output: Any,
    skill_has_schema: bool,
    evidence_ledger: EvidenceLedger | None = None,
    *,
    max_rounds: int = _MAX_TOOL_ROUNDS,
    threshold: int = _NUDGE_OUTPUT_THRESHOLD,
) -> str | None:
    """Nudge when the agent should produce output."""
    if not skill_has_schema:
        return None
    if round_num >= threshold and final_output is None:
        remaining = max_rounds - round_num - 1
        entry_count = len(evidence_ledger.entries) if evidence_ledger else 0
        populated = len(evidence_ledger.populated_fields()) if evidence_ledger else 0
        gap_count = len(evidence_ledger.gaps) if evidence_ledger else 0
        return (
            f'NUDGE: You have completed {round_num + 1} of {max_rounds} tool '
            f'rounds without producing the required JSON output. You have '
            f'{remaining} round(s) left.\n\n'
            f'Evidence state: {entry_count} entries across {populated} fields, '
            f'{gap_count} unresolved gaps.\n\n'
            'ACTION REQUIRED:\n'
            '1. If you have findings from previous tool calls that are NOT yet '
            'in the evidence ledger, call `update_evidence` for each one NOW.\n'
            '2. Produce your final JSON output immediately using recorded evidence.\n'
            '3. For any data you could not find, set `requires_human_review: true` '
            'and list the gaps in `missing_documents`.'
        )
    return None


def _detect_repetition_nudge(
    tool_calls_history: list[list[str]],
    *,
    window: int = _NUDGE_REPETITION_WINDOW,
    count: int = _NUDGE_REPETITION_COUNT,
    expected_repetitive_tools: list[str] | None = None,
) -> str | None:
    """Nudge when the agent is repeating similar tool patterns."""
    if len(tool_calls_history) < window:
        return None
    recent = tool_calls_history[-window:]
    flat = [name for round_tools in recent for name in round_tools]
    if not flat:
        return None
    counts = _Counter(flat)
    most_common_name, most_common_count = counts.most_common(1)[0]
    # Skip nudge for tools declared as expected-repetitive by the skill
    if expected_repetitive_tools and most_common_name in expected_repetitive_tools:
        return None
    if most_common_count >= count:
        return (
            f'NUDGE: You have called `{most_common_name}` {most_common_count} times '
            f'in the last {window} rounds with diminishing returns.\n\n'
            'STOP repeating this tool. Take ONE of these actions instead:\n'
            f'- If previous `{most_common_name}` calls returned useful data you '
            'have not recorded, call `update_evidence` to capture those findings now.\n'
            '- If you are stuck, call `search_conversation_history` to review '
            'what you have already tried and find a different angle.\n'
            '- If you need a different methodology, call `lookup_skill` to discover '
            'relevant guidance.\n'
            '- If you have enough information, produce your final JSON output now '
            'and set `requires_human_review: true` for remaining gaps.'
        )
    return None


def _detect_plan_reminder_nudge(
    round_num: int,
    plan_text: str,
    evidence_ledger: EvidenceLedger | None,
    *,
    max_rounds: int = _MAX_TOOL_ROUNDS,
) -> str | None:
    """Nudge with a plan reminder at the midpoint if progress is sparse."""
    midpoint = max_rounds // 2
    if round_num != midpoint:
        return None
    populated = 0
    entry_count = 0
    gap_count = 0
    if evidence_ledger:
        populated = len(evidence_ledger.populated_fields())
        entry_count = len(evidence_ledger.entries)
        gap_count = len(evidence_ledger.gaps)
    if populated < _MIN_EVIDENCE_FOR_PLAN_NUDGE:
        remaining = max_rounds - round_num - 1
        return (
            f'NUDGE: You are at round {round_num + 1}/{max_rounds} (halfway) '
            f'with only {entry_count} evidence entries across {populated} fields '
            f'and {gap_count} gaps recorded. You have {remaining} rounds left.\n\n'
            'ACTION REQUIRED:\n'
            '1. Call `update_evidence` NOW to record any findings from previous '
            'tool calls that you have not yet logged — the evidence ledger is your '
            'primary data source for output synthesis.\n'
            '2. Review your plan and prioritize the highest-value remaining steps:\n\n'
            + plan_text[:_PLAN_NUDGE_TRUNCATE_LEN]
            + (
                '\n... [plan truncated]'
                if len(plan_text) > _PLAN_NUDGE_TRUNCATE_LEN
                else ''
            )
            + '\n\n3. If key data sources are unavailable, call `update_evidence` '
            'with action `add_gap` to record what is missing and why, rather than '
            'retrying indefinitely.'
        )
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
                    items.append(str(item))
            out['content'] = items
        else:
            out['content'] = str(content) if content is not None else ''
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
            f.write(_json_mod.dumps(line, default=str) + '\n')

    logger.debug(
        'Appended %d messages (total %d) for step %d to %s',
        len(new_messages),
        len(messages),
        step_number,
        path,
    )
    return len(messages)


def _load_step_conversation(workspace_dir: str, step_number: int) -> dict | None:
    """Load a step's saved conversation.

    Checks for JSONL first (new format), falls back to legacy JSON.
    Returns a dict with ``step_number`` and ``messages`` keys.
    """
    # Try JSONL first
    jsonl_path = _Path(_conversation_file_path(workspace_dir, step_number, fmt='jsonl'))
    if jsonl_path.exists():
        try:
            messages: list[dict] = []
            with jsonl_path.open(encoding='utf-8') as f:
                for raw_line in f:
                    line = raw_line.strip()
                    if line:
                        entry = _json_mod.loads(line)
                        messages.append(
                            {
                                'role': entry.get('role', ''),
                                'content': entry.get('content', ''),
                            }
                        )
        except (OSError, _json_mod.JSONDecodeError):
            pass
        else:
            return {'step_number': step_number, 'messages': messages}

    # Fallback to legacy JSON
    json_path = _Path(_conversation_file_path(workspace_dir, step_number, fmt='json'))
    try:
        with json_path.open(encoding='utf-8') as f:
            return _json_mod.load(f)
    except (FileNotFoundError, _json_mod.JSONDecodeError):
        return None


def _truncate_conversation_messages(
    messages: list[dict],
    budget: int,
) -> tuple[list[dict], int]:
    """Truncate a step's messages to fit within a character budget.

    Strategy:
    - ALWAYS keep the first user message (the step instruction).
    - Remove oldest tool rounds first; keep most-recent messages up to budget.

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

    # Process remaining messages from NEWEST to OLDEST
    kept_from_end: list[dict] = []
    for msg in reversed(messages[1:]):
        msg_len = len(_json_mod.dumps(msg, default=str))
        if msg_len <= remaining_budget:
            kept_from_end.append(msg)
            remaining_budget -= msg_len
        else:
            break

    kept_from_end.reverse()
    result = [first_msg, *kept_from_end]

    # ---- Repair tool_use / tool_result pairing after truncation ----
    # The Anthropic API requires every tool_result to reference a tool_use
    # in the *immediately preceding* assistant message.  Truncation may drop
    # an assistant message while keeping the subsequent user message that
    # contains its tool_result blocks, causing a 400 error.  Fix: collect
    # tool_use IDs from each assistant message and strip any orphaned
    # tool_result blocks from the following user message.
    i = 0
    while i < len(result):
        msg = result[i]
        if msg.get('role') == 'user' and isinstance(msg.get('content'), list):
            # Gather tool_use IDs from the preceding assistant message
            valid_ids: set[str] = set()
            if i > 0 and result[i - 1].get('role') == 'assistant':
                prev_content = result[i - 1].get('content', [])
                if isinstance(prev_content, list):
                    for blk in prev_content:
                        if isinstance(blk, dict) and blk.get('type') == 'tool_use':
                            valid_ids.add(blk.get('id', ''))

            # Strip tool_result blocks whose tool_use_id is missing
            cleaned = [
                blk
                for blk in msg['content']
                if not (
                    isinstance(blk, dict)
                    and blk.get('type') == 'tool_result'
                    and blk.get('tool_use_id', '') not in valid_ids
                )
            ]
            if not cleaned:
                # Entire message was orphaned tool_results — remove it
                result.pop(i)
                continue
            if len(cleaned) != len(msg['content']):
                result[i] = {**msg, 'content': cleaned}
        i += 1

    chars_used = budget - remaining_budget + first_len
    return result, chars_used


def _extract_block_text(blk: dict) -> str:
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
        return str(blk.get('content', ''))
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
    tracer: AgentTracer | None = None,  # noqa: ARG001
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
            if call_budget is not None:
                call_budget.consume()

            summary_response = _client.messages.create(
                model='claude-haiku-4-5-20251001',
                max_tokens=512,
                system=(
                    'Summarize the search results concisely. '
                    'Focus on key findings and values.'
                ),
                messages=[
                    {
                        'role': 'user',
                        'content': (
                            'Summarize these conversation history search '
                            'results:\n\n' + raw_result
                        ),
                    }
                ],
            )

            summary_text = ''
            for resp_blk in summary_response.content:
                if resp_blk.type == 'text':
                    summary_text += resp_blk.text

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
) -> Any:
    """Route a tool call to the correct implementation."""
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

    if tool_name == ToolName.EXTRACT_EXCEL:
        from agent_runtime.tools.excel_toolkit import extract_excel_data

        result = extract_excel_data(**inputs)
        if not result.get('has_numeric_data'):
            result['_validation_warning'] = (
                'No numeric data extracted. The workbook may use a different '
                'layout or the target_identifier may not match any headers.'
            )
        return result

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
        from agent_runtime.sub_agent import spawn_sub_agent

        return spawn_sub_agent(
            parent_task=task,
            goal=inputs['goal'],
            inputs=inputs.get('inputs', []),
        )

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


# ---------------------------------------------------------------------------
# Tool schema construction
# ---------------------------------------------------------------------------


def _build_tool_schemas(
    allowed_tools: list[str],
    mcp_tools: list[dict] | None = None,
) -> list[dict]:
    """Return the Anthropic tool schemas for the tools in *allowed_tools*.

    All MCP tools from the catalog are exposed to the agent — the agent
    dynamically decides which tools to call based on schema descriptions.
    """
    schemas: list[dict] = []
    if ToolName.BASH in allowed_tools:
        schemas.append(bash.TOOL_SCHEMA)
    if ToolName.PYTHON in allowed_tools:
        schemas.append(python_tool.TOOL_SCHEMA)
        # Also expose the deterministic Excel extraction tool
        from agent_runtime.tools.excel_toolkit import EXTRACT_TOOL_SCHEMA

        schemas.append(EXTRACT_TOOL_SCHEMA)
    if ToolName.DOWNLOAD in allowed_tools:
        schemas.append(download.TOOL_SCHEMA)
    if any(t.startswith('file_') for t in allowed_tools):
        schemas.extend(file_tools.ALL_SCHEMAS)
    if ToolName.MCP_CLIENT in allowed_tools and mcp_tools:
        schemas.extend(mcp_client.mcp_tools_to_anthropic_schemas(mcp_tools))
    if ToolName.SPAWN_SUB_AGENT in allowed_tools:
        from agent_runtime.sub_agent import (
            TOOL_SCHEMA as _sub_agent_schema,  # noqa: N811
        )

        schemas.append(_sub_agent_schema)

    # Always include the evidence recording tool, scratch pad, history search,
    # and skill lookup
    schemas.append(_EVIDENCE_TOOL_SCHEMA)
    schemas.append(_SCRATCH_PAD_TOOL_SCHEMA)
    schemas.append(_SEARCH_HISTORY_TOOL_SCHEMA)
    schemas.append(_LOOKUP_SKILL_TOOL_SCHEMA)
    return schemas


# ---------------------------------------------------------------------------
# Context document formatting
# ---------------------------------------------------------------------------


def _format_resource_ids(input_context: dict) -> str:
    """Render available resource IDs for the executor's initial message."""
    parts: list[str] = []
    for key, label in (
        ('document_ids', 'Document IDs'),
        ('task_ids', 'Task IDs'),
        ('project_ids', 'Project IDs'),
    ):
        ids = input_context.get(key, [])
        if ids:
            parts.append(f'  - {label}: {", ".join(ids)}')
    if not parts:
        return ''
    return (
        '## Context resources to resolve\n\n'
        'The following resource IDs are provided with this task. Use the '
        'appropriate MCP tools to fetch their content. For documents, retrieve '
        'the content or download URL first, then download and parse as needed.\n\n'
        + '\n'.join(parts)
    )


# ---------------------------------------------------------------------------
# Evidence recording tool schema
# ---------------------------------------------------------------------------

_EVIDENCE_TOOL_NAME = 'update_evidence'

_EVIDENCE_TOOL_SCHEMA: dict = {
    'name': _EVIDENCE_TOOL_NAME,
    'description': (
        'Record a finding or gap in the evidence ledger. Call this AFTER each '
        'successful tool call to record what was extracted. Also call it to '
        'record gaps when information could not be found.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': ['add_entry', 'add_gap', 'add_document_ref'],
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
        },
    },
}

# Scratch pad tool — lets the LLM maintain a free-form markdown workspace

_SCRATCH_PAD_TOOL_NAME = 'scratch_pad'

_SCRATCH_PAD_TOOL_SCHEMA: dict = {
    'name': _SCRATCH_PAD_TOOL_NAME,
    'description': (
        'A persistent markdown scratch pad for working notes and reasoning. '
        'Use it to organise thoughts, track hypotheses, note what has or has '
        'not worked, and carry context across the execution. The scratch pad '
        'persists across all re-plan attempts within a task run.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': ['write', 'append', 'read'],
                'description': (
                    'write: replace the entire scratch pad content; '
                    'append: add text to the end; '
                    'read: return current content'
                ),
            },
            'content': {
                'type': 'string',
                'description': (
                    'Markdown content to write or append. '
                    'Required for write and append actions.'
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
            return value if isinstance(value, target) else target(value)  # type: ignore[arg-type]
        if schema_type == 'boolean' and not isinstance(value, bool):
            if isinstance(value, str):
                return value.lower() in ('true', '1', 'yes')
            return bool(value)
    except (ValueError, TypeError):
        pass
    return value


def _extract_evidence_from_exec(
    raw_result: Any, step_number: int, source: str
) -> list[EvidenceEntry]:
    """Extract evidence from a python3/bash tool result."""
    entries: list[EvidenceEntry] = []
    if isinstance(raw_result, dict) and raw_result.get('exit_code', 1) != 0:
        return entries
    stdout = ''
    if isinstance(raw_result, dict):
        stdout = raw_result.get('stdout', '')
    elif isinstance(raw_result, str):
        stdout = raw_result
    try:
        parsed = _json_mod.loads(stdout.strip())
    except (ValueError, TypeError):
        parsed = None
    if isinstance(parsed, dict):
        for k, v in parsed.items():
            if v is None:
                continue
            # Accept explicit dot-path keys (e.g. "analysis.key_finding")
            # and top-level keys as-is (they become top-level output fields)
            fp = k if ('.' in k or not k.startswith('_')) else None
            if fp:
                entries.append(
                    EvidenceEntry(
                        field_path=fp,
                        value=v,
                        source=source,
                        step_number=step_number,
                        confidence='medium',
                    )
                )
    return entries


def _extract_evidence_from_mcp(
    raw_result: Any, step_number: int, source: str
) -> list[EvidenceEntry]:
    """Extract evidence from an MCP tool result."""
    entries: list[EvidenceEntry] = []
    text = ''
    if isinstance(raw_result, dict):
        text = (
            raw_result.get('response', '')
            or (raw_result.get('data') or {}).get('message', {}).get('response', '')
            or _json_mod.dumps(raw_result)
        )
    elif isinstance(raw_result, str):
        text = raw_result
    try:
        inner = _json_mod.loads(text)
    except (ValueError, TypeError):
        inner = None
    if isinstance(inner, dict):
        for k, v in inner.items():
            if v is None:
                continue
            fp = k if ('.' in k or not k.startswith('_')) else None
            if fp:
                entries.append(
                    EvidenceEntry(
                        field_path=fp,
                        value=v,
                        source=source,
                        step_number=step_number,
                        confidence='medium',
                    )
                )
    return entries


def _auto_extract_evidence(
    tool_name: str,
    _inputs: dict,
    raw_result: Any,
    step_number: int,
    source: str = 'auto',
) -> list[EvidenceEntry]:
    """Deterministically extract EvidenceEntry objects from a raw tool result.

    Called after every tool dispatch.  Writes entries with confidence='medium'
    so LLM-confirmed 'high'-confidence entries always win in merge/best_value.

    Handles three cases:
    - python3 / bash: parse stdout as JSON; map top-level keys to field_paths.
    - MCP tools: try JSON parse of the response body for known field keys.
    - All others: returns empty list (no structured extraction possible).
    """
    if tool_name in (ToolName.PYTHON, ToolName.BASH):
        return _extract_evidence_from_exec(raw_result, step_number, source)
    if mcp_client.is_mcp_tool(tool_name):
        return _extract_evidence_from_mcp(raw_result, step_number, source)
    return []


# ---------------------------------------------------------------------------
# JSON helpers
# ---------------------------------------------------------------------------


def _strip_json_fences(text: str) -> str:
    """Strip markdown code fences (```json ... ```) if present.

    Handles three cases:
    1. Text is entirely a fenced JSON block (``\\`json\\n{...}\\n\\```)
    2. Text contains prose followed by a fenced JSON block — extracts the block
    3. Text contains a bare JSON object (possibly after prose) — extracts it
    """
    cleaned = text.strip()

    # Case 1: fences at start/end
    if cleaned.startswith('```'):
        cleaned = re.sub(r'^```(?:json)?\s*\n?', '', cleaned)
        cleaned = re.sub(r'\n?```\s*$', '', cleaned)
        return cleaned.strip()

    # Case 2: prose followed by a fenced JSON block — extract the fenced block
    fence_match = re.search(r'```(?:json)?\s*\n(\{.*?\})\s*\n?```', cleaned, re.DOTALL)
    if fence_match:
        return fence_match.group(1).strip()

    # Case 3: bare JSON object somewhere in the text (last { ... } block)
    # Find the last top-level JSON object by scanning for balanced braces
    last_brace = cleaned.rfind('{')
    if last_brace >= 0:
        depth = 0
        in_string = False
        escape_next = False
        for i in range(last_brace, len(cleaned)):
            ch = cleaned[i]
            if escape_next:
                escape_next = False
                continue
            if ch == '\\' and in_string:
                escape_next = True
                continue
            if ch == '"' and not escape_next:
                in_string = not in_string
                continue
            if in_string:
                continue
            if ch == '{':
                depth += 1
            elif ch == '}':
                depth -= 1
                if depth == 0:
                    candidate = cleaned[last_brace : i + 1]
                    try:
                        _json_mod.loads(candidate)
                    except (ValueError, TypeError):
                        pass
                    else:
                        return candidate
                    break

    return cleaned


def _is_valid_json(text: str) -> bool:
    """Return True if *text* (possibly wrapped in markdown fences) is a valid JSON object."""
    cleaned = _strip_json_fences(text)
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


def _ensure_json_output(  # noqa: PLR0915
    output: Any,
    skill: SkillConfig,
    results: list[StepResult],
    step_summaries: list[str],
    tracer: AgentTracer,
    _task: TaskRequest | None = None,
    call_budget: CallBudget | None = None,
    full_step_outputs: list[str] | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    workspace_dir: str | None = None,
) -> tuple[Any, bool]:
    """If *output* is not valid JSON but the skill requires it, attempt synthesis.

    Makes one final LLM call asking the model to produce the required JSON
    from the accumulated step results.  Uses full (non-truncated) step outputs
    when available for better synthesis quality.

    When *evidence_ledger* is provided, it is injected as the PRIMARY source
    of truth — every ledger value must appear in the output.  Step summaries
    become a secondary source for filling gaps.

    When *prior_attempt_output* is provided (from a preceding lifecycle
    attempt), its non-default fields are injected as **established facts**
    so the synthesis doesn't regress values that were already extracted.

    Returns (output, synthesis_failed).  When synthesis_failed is True, the
    caller may choose to trigger a re-plan instead of returning a bad result.
    """
    # If output is already a dict, it's valid structured data — no synthesis needed
    if isinstance(output, dict):
        return output, False

    output_str = str(output)
    if _is_valid_json(output_str):
        # Parse and return the extracted JSON so downstream gets a dict
        try:
            return _json_mod.loads(_strip_json_fences(output_str)), False
        except (ValueError, TypeError):
            pass  # fall through to synthesis

    import json as _json

    logger.warning(
        'Execution output is not valid JSON — attempting synthesis from %d step results',
        len(results),
    )

    # Use full step outputs if available (item 12a), fall back to summaries
    if full_step_outputs:
        summaries_text = '\n\n'.join(full_step_outputs)
    else:
        summaries_text = (
            '\n\n'.join(step_summaries) if step_summaries else '(no step summaries)'
        )

    # Enrich with actual conversation excerpts from stored history
    if workspace_dir and results:
        conv_snippets: list[str] = []
        for sr in results:
            conv = _load_step_conversation(workspace_dir, sr.step_number)
            if conv and conv.get('messages'):
                last_msgs = conv['messages'][-4:]  # last 2 tool rounds
                snippet = f'Step {sr.step_number} conversation tail:\n'
                for cmsg in last_msgs:
                    crole = cmsg.get('role', '?')
                    ccontent = cmsg.get('content', '')
                    if isinstance(ccontent, list):
                        ccontent = ' '.join(
                            item.get('text', str(item))
                            if isinstance(item, dict)
                            else str(item)
                            for item in ccontent
                        )[:_SYNTHESIS_CONTENT_TRUNCATE]
                    elif (
                        isinstance(ccontent, str)
                        and len(ccontent) > _SYNTHESIS_CONTENT_TRUNCATE
                    ):
                        ccontent = ccontent[:_SYNTHESIS_CONTENT_TRUNCATE] + '...'
                    snippet += f'  {crole}: {ccontent}\n'
                conv_snippets.append(snippet)
        if conv_snippets:
            summaries_text += '\n\n## Detailed conversation excerpts\n\n' + '\n\n'.join(
                conv_snippets
            )

    # Build CRITICAL RESULTS block from high-confidence calculation_trail ledger entries.
    critical_results_block = ''
    if evidence_ledger is not None and evidence_ledger.entries:
        calc_entries = [
            e
            for e in evidence_ledger.entries
            if e.field_path.startswith('calculation_trail.') and e.confidence == 'high'
        ]
        if calc_entries:
            calc_lines = [
                f'  {e.field_path}: {e.value!r}  (source: {e.source}, step {e.step_number})'
                for e in calc_entries
            ]
            critical_results_block = (
                '## CRITICAL RESULTS — calculation_trail ledger entries\n\n'
                'The following calculation_trail values were recorded with '
                'high confidence during execution. Use ONLY these values for '
                'calculation_trail fields in the output — do NOT infer, '
                'round, or fabricate values from step text.\n\n'
                + '\n'.join(calc_lines)
                + '\n\n'
            )

    # Build evidence ledger section (PRIMARY source for grounded synthesis)
    ledger_section = ''
    if evidence_ledger is not None and (
        evidence_ledger.entries or evidence_ledger.gaps
    ):
        ledger_section = (
            '## Evidence Ledger (PRIMARY SOURCE — use these values)\n\n'
            'The following values were extracted during execution with source '
            'attribution. These are GROUND TRUTH — every value below MUST appear '
            'in the corresponding output field. Do NOT substitute, round, or omit '
            'any ledger value.\n\n'
            + evidence_ledger.to_summary()
            + '\n\nIMPORTANT RULES:\n'
            '1. If a field has a ledger entry, use that EXACT value.\n'
            '2. If a field has no ledger entry but HAS a gap entry, set the field '
            'to a sensible default and add the gap description to missing_documents.\n'
            '3. If a field has neither entry nor gap, state "NOT_EXTRACTED" and '
            'set requires_human_review to true.\n'
            '4. `calculation_trail.component_values` MUST be sourced from the '
            'CRITICAL RESULTS block above. If there are no ledger entries for '
            '`calculation_trail.component_values`, output `[]`. Do NOT fabricate '
            'or infer component values from step summaries or stdout text.\n\n'
        )

    # Build established-facts section from prior attempt output so the
    # synthesis doesn't regress already-extracted values (Bug 2).
    established_facts_section = ''
    if prior_attempt_output is not None:
        prior_json_str = None
        if isinstance(prior_attempt_output, dict):
            prior_json_str = _json.dumps(prior_attempt_output, indent=2, default=str)
        elif isinstance(prior_attempt_output, str) and _is_valid_json(
            prior_attempt_output
        ):
            prior_json_str = _strip_json_fences(prior_attempt_output)
        if prior_json_str:
            # Truncate to avoid blowing up context
            if len(prior_json_str) > _PRIOR_ATTEMPT_TRUNCATE_LEN:
                prior_json_str = (
                    prior_json_str[:_PRIOR_ATTEMPT_TRUNCATE_LEN] + '\n... [truncated]'
                )
            established_facts_section = (
                '\n\n## Established facts from prior attempt\n\n'
                'A previous execution attempt already extracted the following '
                'values. These are ESTABLISHED FACTS — preserve every non-zero, '
                'non-empty value below unless the current step results provide '
                'a clearly corrected replacement. Do NOT regress numeric fields '
                'to 0 or empty strings when the prior attempt had a substantive '
                'value.\n\n'
                f'```json\n{prior_json_str}\n```'
            )

    messages: list[dict[str, Any]] = [
        {
            'role': 'user',
            'content': (
                'The agent execution has completed but the output is not in the '
                'required JSON format.\n\n'
                + (critical_results_block if critical_results_block else '')
                + (f'{ledger_section}\n\n' if ledger_section else '')
                + 'Step execution details '
                + (
                    '(use ONLY to fill gaps not covered by the evidence ledger '
                    'above):\n'
                    if ledger_section
                    else '(accumulated step results):\n'
                )
                + f'{summaries_text}\n\n'
                f'{established_facts_section}\n\n'
                'Using the information above, produce a valid JSON object '
                'matching the required output schema. If information is missing, '
                'set requires_human_review to true and list missing items in '
                'missing_documents. Return raw JSON only. Do not wrap in markdown '
                'code fences, backticks, or any other formatting.\n\n'
                f'Required schema:\n```json\n{_json.dumps(skill.output_schema, indent=2)}\n```'
            ),
        }
    ]

    model = skill.resolve_model('execute')

    try:
        response = _client.messages.create(
            model=model,
            max_tokens=4096,
            system=skill.instructions,
            messages=messages,
        )

        if call_budget is not None:
            call_budget.consume()

        tracer.llm_call(
            model=model,
            prompt=messages,
            response=[b.model_dump() for b in response.content],
            name='output-synthesis',
            parent=parent_span,
        )

        for block in response.content:
            if block.type == 'text' and _is_valid_json(block.text):
                logger.info('Output synthesis produced valid JSON')
                return _json.loads(_strip_json_fences(block.text)), False
    except BudgetExhaustedError:
        raise
    except Exception as exc:
        logger.warning('Output synthesis LLM call failed: %s', exc)
        return output, True
    else:
        logger.warning(
            'Output synthesis did not produce valid JSON — flagging for re-plan'
        )
        return output, True


# ---------------------------------------------------------------------------
# Resolved-context preamble for prompts
# ---------------------------------------------------------------------------


def _build_manifest_parts(
    download_manifest: Any,
    evidence_ledger: EvidenceLedger | None,
    python_opened_paths: set[str] | None,
) -> list[str]:
    """Build context parts for the download manifest section."""
    parsed_doc_ids: set[str] = set()
    if evidence_ledger:
        all_doc_ids = {
            e.document_id for e in download_manifest.entries.values() if e.document_id
        }
        for ledger_entry in evidence_ledger.entries:
            src = ledger_entry.source or ''
            for doc_id in all_doc_ids:
                if doc_id in src:
                    parsed_doc_ids.add(doc_id)

    extracted_lines = []
    available_lines = []
    opened = python_opened_paths or set()
    for manifest_entry in download_manifest.entries.values():
        size_kb = manifest_entry.size_bytes // 1024
        is_parsed = (
            manifest_entry.document_id in parsed_doc_ids
            or manifest_entry.path in opened
        )
        filename = manifest_entry.filename or manifest_entry.path.rsplit('/', 1)[-1]
        if is_parsed:
            extracted_lines.append(
                f'  - [EXTRACTED] {filename}  '
                f'(doc_id: {manifest_entry.document_id}, content extracted in prior step — '
                f'do NOT re-open or re-download)'
            )
        else:
            available_lines.append(
                f'  - {manifest_entry.path}  '
                f'({size_kb} KB, doc_id: {manifest_entry.document_id})'
            )

    parts: list[str] = []
    if extracted_lines:
        parts.append(
            'EXTRACTED DOCUMENTS (fields already in RESOLVED VALUES above — '
            'do NOT re-read, re-download, or re-open these files):\n'
            + '\n'.join(extracted_lines)
        )
    if available_lines:
        parts.append(
            'DOWNLOADED FILES (already on disk — use local path directly, '
            'do NOT call any MCP download-URL tool or re-download):\n'
            + '\n'.join(available_lines)
        )
    return parts


def _format_resolved_context(
    evidence_ledger: EvidenceLedger | None,
    download_manifest: Any | None,
    python_opened_paths: set[str] | None = None,
) -> str:
    """Build an 'ESTABLISHED CONTEXT' preamble for prompts.

    Pulls high-confidence evidence entries from the ledger and the list of
    already-downloaded files from the manifest, then formats them as concrete
    resolved facts.  Injecting this at the top of each prompt makes it
    architecturally impossible for the LLM to conclude it needs to re-download
    or re-parse a document that is already available.
    """
    parts: list[str] = []

    # -- High-confidence ledger entries → resolved facts -----------------------
    if evidence_ledger and evidence_ledger.entries:
        high_conf = [
            e
            for e in evidence_ledger.entries
            if e.confidence == 'high' and not e.field_path.startswith('_')
        ]
        if high_conf:
            lines = [
                f'  - {e.field_path}: {e.value!r}  (source: {e.source})'
                for e in high_conf
            ]
            parts.append(
                'RESOLVED VALUES (already extracted — do NOT re-read source docs '
                'to get these):\n' + '\n'.join(lines)
            )

    # -- Download manifest → available local files ----------------------------
    if download_manifest is not None and getattr(download_manifest, 'entries', None):
        parts.extend(
            _build_manifest_parts(
                download_manifest, evidence_ledger, python_opened_paths
            )
        )

    if not parts:
        return ''

    return (
        '## ESTABLISHED CONTEXT — READ BEFORE ACTING\n\n'
        'The information below was produced by prior tool calls in this task.\n'
        'Do NOT call any tool to re-read, re-download, re-parse, or re-extract '
        'these values.  Use them directly.\n\n' + '\n\n'.join(parts)
    )


# ---------------------------------------------------------------------------
# Public API — Autonomous single-loop execution
# ---------------------------------------------------------------------------


def execute(  # noqa: PLR0915
    plan: AgentPlan,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    download_manifest: Any | None = None,
    scratch_pad: ScratchPad | None = None,
    workspace_dir: str | None = None,
) -> tuple[list[StepResult], Any, bool]:
    """Execute the plan autonomously in a single continuous conversation.

    The agent receives the plan text and task context, then runs tool calls
    in a loop until it decides it's done (produces a text response with no
    tool calls).  Conversation history is checkpointed periodically to JSON
    and truncated when the context window fills up.  The agent can use
    ``search_conversation_history`` to recover truncated information.

    Returns ``(step_results, final_output, budget_exceeded)``.
    """
    budget: ExecutionBudget = skill.execution_budget
    budget_exceeded = False
    step_number = 1  # single execution — always step 1

    # ---- Resolve execution limits from skill config -------------------------
    fm = skill.frontmatter
    max_tool_rounds = fm.execution.max_tool_rounds or _MAX_TOOL_ROUNDS
    execution_timeout = fm.execution.timeout_seconds or _EXECUTION_TIMEOUT_SECONDS
    max_mcp_calls = fm.execution.max_mcp_calls or _MAX_MCP_CALLS
    max_query_tool_calls = fm.execution.max_query_tool_calls or _MAX_QUERY_TOOL_CALLS
    context_budget = fm.execution.context_budget_chars or _CONTEXT_WINDOW_CHAR_BUDGET
    checkpoint_interval = fm.execution.checkpoint_interval or _CHECKPOINT_INTERVAL
    tool_result_limit = fm.execution.tool_result_limit or _TOOL_RESULT_LIMIT
    reasoning_summary_limit = (
        fm.execution.reasoning_summary_limit or _REASONING_SUMMARY_LIMIT
    )
    execute_max_tokens = fm.execution.max_tokens or _EXECUTE_MAX_TOKENS

    # Nudge config
    nudge_output_threshold = fm.nudge.output_threshold or _NUDGE_OUTPUT_THRESHOLD
    nudge_rep_window = fm.nudge.repetition_window or _NUDGE_REPETITION_WINDOW
    nudge_rep_count = fm.nudge.repetition_count or _NUDGE_REPETITION_COUNT
    nudge_cooldown = fm.nudge.cooldown or _NUDGE_COOLDOWN
    nudge_expected_rep_tools = fm.nudge.expected_repetitive_tools or []
    dedup_mode = fm.nudge.dedup_mode or 'moderate'

    # Dynamic query fields for near-duplicate detection
    query_fields = _get_query_fields(skill, mcp_tools)

    tool_schemas = _build_tool_schemas(skill.allowed_tools, mcp_tools)

    # ---- Build system prompt ------------------------------------------------
    system = skill.instructions

    # ---- Build initial user message -----------------------------------------
    user_parts: list[str] = []

    # Resolved context preamble (FIRST so LLM sees it before anything else)
    python_opened_paths: set[str] = set()
    resolved_ctx = _format_resolved_context(
        evidence_ledger, download_manifest, python_opened_paths=python_opened_paths
    )
    if resolved_ctx:
        user_parts.append(resolved_ctx)

    # Plan text
    user_parts.append(
        '## Execution Plan\n\n'
        'Follow this strategy to complete the task. Use your judgment on '
        'what tools to call and when. When you have gathered all needed '
        'information, produce the final output as a JSON object.\n\n' + plan.plan_text
    )

    # Task description and context
    user_parts.append(
        f'Task description: {task.input_context.get("task_description", "")}\n'
        f'Input context: {task.input_context}'
    )

    # Submission target — surface agent_task_id so the agent doesn't have
    # to fish it out of prior tool results
    if task.agent_task_id:
        user_parts.append(
            '## Submission Target\n\n'
            'When you are ready to submit your final output, use '
            '`mcp_submit_agent_task_response` with this ID:\n\n'
            f'**agent_task_id:** `{task.agent_task_id}`\n\n'
            'Copy this value exactly — do not modify or guess.'
        )

    # Context resource IDs for the agent to resolve via MCP tools
    resource_id_text = _format_resource_ids(task.input_context)
    if resource_id_text:
        user_parts.append(resource_id_text)

    # Evidence ledger
    if evidence_ledger is not None and (
        evidence_ledger.entries or evidence_ledger.gaps
    ):
        ledger_text = evidence_ledger.to_summary()
        user_parts.append(
            '## Full evidence ledger\n\n'
            'Complete record of all findings and gaps across prior attempts. '
            'Focus on filling the gaps — do NOT re-extract values already '
            'listed in the ESTABLISHED CONTEXT block above.\n\n' + ledger_text
        )

    # Scratch pad
    if scratch_pad is not None and scratch_pad.content:
        user_parts.append(
            '## Scratch Pad\n\n'
            'Your working notes from prior attempts:\n\n' + scratch_pad.content
        )

    # Output schema requirement
    if skill.output_schema:
        import json

        user_parts.append(
            '## Output requirement\n\n'
            'When you have gathered all needed information, your FINAL text '
            'response MUST be a valid JSON object matching the required output '
            'schema. Do NOT output prose, commentary, or partial results — '
            'output ONLY the JSON object.\n\n'
            f'Required schema:\n```json\n{json.dumps(skill.output_schema, indent=2)}\n```'
        )

    messages: list[dict[str, Any]] = [
        {'role': 'user', 'content': '\n\n'.join(user_parts)}
    ]

    # ---- Execution state ----------------------------------------------------
    final_output: Any = None
    last_tool_output: Any = None
    _seen_tool_calls: dict[str, Any] = {}
    _seen_queries: dict[frozenset[str], Any] = {}
    _query_tool_calls = 0
    _mcp_calls = 0
    _mcp_skipped = False
    step_ledger_entries: list[EvidenceEntry] = []
    step_ledger_gaps: list[UnresolvedGap] = []
    sub_agent_counter: dict = {'count': 0}
    python_call_cache: dict[str, Any] = {}
    download_call_cache: dict[str, Any] = {}
    _last_checkpointed_count = 0  # tracks JSONL incremental append progress
    _tool_calls_history: list[
        list[str]
    ] = []  # tool names per round (for nudge detection)
    _last_nudge_rounds: dict[str, int] = {}  # nudge_type → last round fired
    _pinned_skills: list[str] = []  # skills discovered mid-run via lookup_skill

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

            # ---- Context window management ----------------------------------
            # Proactive truncation: trim at 60% of budget to avoid sending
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

            # ---- Inject pinned skills into system prompt ----------------------
            active_system = system
            if _pinned_skills:
                active_system += (
                    '\n\n# Discovered Skills (pinned mid-execution)\n\n'
                    + '\n\n---\n\n'.join(_pinned_skills)
                )

            # ---- Budget warning injection -----------------------------------
            if call_budget is not None and call_budget.at_warning_threshold:
                active_system += (
                    f'\n\nBUDGET WARNING: You have {call_budget.remaining} LLM calls '
                    'remaining. Produce output with available information rather than '
                    'performing additional searches. Set requires_human_review: true '
                    'for any gaps.'
                )

            # ---- LLM call ---------------------------------------------------
            response = _client.messages.create(
                model=exec_model,
                max_tokens=execute_max_tokens,
                system=active_system,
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
                    messages.append({'role': 'assistant', 'content': response.content})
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

                    # --- Evidence recording tool (handled locally) ---
                    if block.name == _EVIDENCE_TOOL_NAME:
                        action = block.input.get('action')
                        if action == 'add_entry':
                            raw_value = block.input.get('value')
                            field_path = block.input.get('field_path', '')
                            # Coerce value to match the output schema type
                            if skill.output_schema:
                                expected_type = _resolve_schema_type(
                                    field_path, skill.output_schema
                                )
                                raw_value = _coerce_to_schema_type(
                                    raw_value, expected_type
                                )
                            entry = EvidenceEntry(
                                field_path=field_path,
                                value=raw_value,
                                source=block.input.get('source', 'unknown'),
                                step_number=step_number,
                                confidence=block.input.get('confidence', 'high'),
                            )
                            step_ledger_entries.append(entry)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Evidence recorded: {entry.field_path} = {entry.value!r}',
                                }
                            )
                        elif action == 'add_gap':
                            gap = UnresolvedGap(
                                field_path=block.input.get('field_path', ''),
                                description=block.input.get('description', ''),
                                queries_tried=block.input.get('queries_tried', []),
                                step_number=step_number,
                            )
                            step_ledger_gaps.append(gap)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Gap recorded: {gap.field_path} — {gap.description}',
                                }
                            )
                        elif action == 'add_document_ref':
                            ref = block.input.get('document_ref', '')
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Document reference recorded: {ref}',
                                }
                            )
                            step_ledger_entries.append(
                                EvidenceEntry(
                                    field_path='_document_refs',
                                    value=ref,
                                    source='agent',
                                    step_number=step_number,
                                )
                            )
                        else:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Unknown evidence action: {action}',
                                    'is_error': True,
                                }
                            )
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
                        if sp_action == 'write' and scratch_pad is not None:
                            sp_content = block.input.get('content', '')
                            sp_ver = scratch_pad.write(sp_content, step_number)
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={
                                    'version': sp_ver,
                                    'content': scratch_pad.content,
                                    'char_count': len(scratch_pad.content),
                                },
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'Scratch pad updated (v{sp_ver}). '
                                        f'{len(scratch_pad.content)} chars.'
                                    ),
                                }
                            )
                        elif sp_action == 'append' and scratch_pad is not None:
                            sp_content = block.input.get('content', '')
                            sp_ver = scratch_pad.append(sp_content, step_number)
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={
                                    'version': sp_ver,
                                    'content': scratch_pad.content,
                                    'char_count': len(scratch_pad.content),
                                },
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'Scratch pad appended (v{sp_ver}). '
                                        f'{len(scratch_pad.content)} chars total.'
                                    ),
                                }
                            )
                        elif sp_action == 'read':
                            sp_text = (
                                scratch_pad.read() if scratch_pad is not None else ''
                            )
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
                            {
                                'tool': block.name,
                                'result': f'{sp_action}',
                            }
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
                        from agent_runtime.skills import lookup_skill as _lookup_skill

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

                    # --- Sub-agent budget guard ---
                    if block.name == ToolName.SPAWN_SUB_AGENT:
                        if sub_agent_counter['count'] >= budget.max_sub_agents:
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
                        sub_agent_counter['count'] += 1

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

                    # --- Near-duplicate query detection for MCP tools ---
                    # Applies to any MCP tool whose input has a text query field.
                    if mcp_client.is_mcp_tool(block.name):
                        _query_tokens = _tokenize_query(block.input, query_fields)
                        if _query_tokens is not None:
                            # Per-execution query tool budget
                            _query_tool_calls += 1
                            if _query_tool_calls > max_query_tool_calls:
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            f'QUERY LIMIT: You have made '
                                            f'{max_query_tool_calls} query-based '
                                            'MCP calls. Proceed with available data '
                                            '— set requires_human_review: true and '
                                            'list missing items in missing_documents.'
                                        ),
                                        'is_error': True,
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': 'BLOCKED: query tool limit exceeded',
                                    }
                                )
                                continue

                            # Near-duplicate query check (Jaccard similarity)
                            _cached_q = _find_similar_query(
                                _query_tokens, _seen_queries, mode=dedup_mode
                            )
                            if _cached_q is not None:
                                logger.info(
                                    'Similar query detected (Jaccard >= %.1f) '
                                    'for %s — returning cached result',
                                    _JACCARD_THRESHOLD,
                                    block.name,
                                )
                                output_str = str(_cached_q)
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            '[Near-duplicate query — returning cached '
                                            'result from a previous call with '
                                            'equivalent search terms. Do NOT retry with '
                                            'rephrased queries.]\n\n'
                                            + _summarize_large_output(
                                                output_str, tool_result_limit
                                            )
                                        ),
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': f'[near-dup cached] {_summarize_large_output(output_str, reasoning_summary_limit)}',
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
                        step_ledger_entries.extend(
                            _auto_extract_evidence(
                                block.name,
                                block.input,
                                output,
                                step_number,
                                f'{block.name}:cached',
                            )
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
                            step_ledger_entries.extend(
                                _auto_extract_evidence(
                                    block.name,
                                    block.input,
                                    output,
                                    step_number,
                                    f'{block.name}:cached',
                                )
                            )
                            continue

                    # --- Dispatch non-MCP tools immediately (sequential) ---
                    try:
                        with tracer.tool_span(
                            block.name, block.input, parent=parent_span
                        ) as _ts:
                            output = _dispatch_tool(
                                block.name,
                                block.input,
                                task=task,
                                mcp_tools=mcp_tools,
                                download_manifest=download_manifest,
                            )
                            _ts.set_output(output)

                        _seen_tool_calls[_call_key] = output

                        # Store result in download cache
                        if block.name == ToolName.DOWNLOAD:
                            download_call_cache[_call_key] = output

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
                        # Auto-extract evidence from tool result
                        step_ledger_entries.extend(
                            _auto_extract_evidence(
                                block.name,
                                block.input,
                                output,
                                step_number,
                                f'{block.name}:execute',
                            )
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
                        _mcp_skipped = True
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
                        continue

                    # Post-dispatch processing: caching
                    output = raw_output
                    tracer.tool_call(
                        tool=blk.name,
                        inputs=blk.input,
                        output=output,
                        parent=parent_span,
                    )

                    _seen_tool_calls[ck] = output
                    # Cache query tokens for dedup (any MCP tool with a query field)
                    tset = _tokenize_query(blk.input, query_fields)
                    if tset:
                        _seen_queries[frozenset(tset)] = output
                    last_tool_output = output
                    output_str = str(output)

                    result_content = _summarize_large_output(
                        output_str, tool_result_limit
                    )
                    if len(output_str) > tool_result_limit:
                        result_content = (
                            f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                            f'showing first {tool_result_limit:,}]\n' + result_content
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
                    # Auto-extract evidence from MCP result
                    step_ledger_entries.extend(
                        _auto_extract_evidence(
                            blk.name,
                            blk.input,
                            output,
                            step_number,
                            f'{blk.name}:execute',
                        )
                    )

                _pending_mcp.clear()

            if not has_tool_use:
                break

            # Feed tool results back into conversation
            messages.append({'role': 'assistant', 'content': response.content})
            messages.append({'role': 'user', 'content': tool_results})

            # ---- Mid-execution nudge detection ------------------------------
            round_tool_names = [tc['tool'] for tc in tool_calls_summary]
            _tool_calls_history.append(round_tool_names)

            nudge_msg = None
            # Priority 1: Output nudge
            if (
                _last_nudge_rounds.get('output', -nudge_cooldown) + nudge_cooldown
                <= round_num
            ):
                nudge_msg = _detect_output_nudge(
                    round_num,
                    final_output,
                    bool(skill.output_schema),
                    evidence_ledger=evidence_ledger,
                    max_rounds=max_tool_rounds,
                    threshold=nudge_output_threshold,
                )
                if nudge_msg:
                    _last_nudge_rounds['output'] = round_num

            # Priority 2: Repetition nudge
            if nudge_msg is None and (
                _last_nudge_rounds.get('repetition', -nudge_cooldown) + nudge_cooldown
                <= round_num
            ):
                nudge_msg = _detect_repetition_nudge(
                    _tool_calls_history,
                    window=nudge_rep_window,
                    count=nudge_rep_count,
                    expected_repetitive_tools=nudge_expected_rep_tools,
                )
                if nudge_msg:
                    _last_nudge_rounds['repetition'] = round_num

            # Priority 3: Plan reminder
            if nudge_msg is None and (
                _last_nudge_rounds.get('plan', -nudge_cooldown) + nudge_cooldown
                <= round_num
            ):
                nudge_msg = _detect_plan_reminder_nudge(
                    round_num,
                    plan.plan_text,
                    evidence_ledger,
                    max_rounds=max_tool_rounds,
                )
                if nudge_msg:
                    _last_nudge_rounds['plan'] = round_num

            if nudge_msg:
                logger.info(
                    'Injecting nudge at round %d: %s',
                    round_num + 1,
                    nudge_msg[:100],
                )
                messages.append({'role': 'user', 'content': nudge_msg})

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

        # ---- Merge evidence into the shared ledger --------------------------
        if evidence_ledger is not None:
            for entry in step_ledger_entries:
                evidence_ledger.add_entry(entry)
            for gap in step_ledger_gaps:
                evidence_ledger.add_gap(gap)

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
                final_output = _json_mod.loads(_strip_json_fences(final_output))

        # ---- Output synthesis guard -----------------------------------------
        synthesis_failed = False
        if skill.output_schema and (final_output is not None or step_ledger_entries):
            step_result = StepResult(
                step_number=step_number,
                success=True,
                output=final_output,
                skipped_mcp=_mcp_skipped,
                ledger_entries=step_ledger_entries,
                ledger_gaps=step_ledger_gaps,
            )
            final_output, synthesis_failed = _ensure_json_output(
                final_output,
                skill,
                [step_result],
                [],  # no step summaries in single-loop model
                tracer,
                _task=task,
                call_budget=call_budget,
                parent_span=parent_span,
                prior_attempt_output=prior_attempt_output,
                evidence_ledger=evidence_ledger,
                workspace_dir=workspace_dir,
            )
            budget_exceeded = budget_exceeded or synthesis_failed

    except BudgetExhaustedError:
        logger.warning('LLM call budget exhausted during execution')
        budget_exceeded = True

    step_result = StepResult(
        step_number=step_number,
        success=True,
        output=final_output,
        skipped_mcp=_mcp_skipped,
        ledger_entries=step_ledger_entries,
        ledger_gaps=step_ledger_gaps,
    )

    return [step_result], final_output, budget_exceeded
