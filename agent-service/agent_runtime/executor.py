from __future__ import annotations

import datetime as _datetime
import hashlib as _hashlib
import json as _json_mod
import logging
import re
import time
from pathlib import Path as _Path
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.tools import bash, download, file_tools, mcp_client, python_tool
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
# Structural constants (one-off, not duplicated in GLOBAL_DEFAULTS)
# ---------------------------------------------------------------------------

# Conversation history persistence
_CONVERSATION_HISTORY_SUBDIR = 'conversations'
_CONVERSATION_CHAR_BUDGET = 50_000
_SEARCH_MAX_RESULTS = 20
_SEARCH_CONTEXT_CHARS = 500

_COMPRESS_THRESHOLD = 3000  # tool_result content above this is compressed in old rounds

# Nudge heuristics (hardcoded — not per-skill configurable)
_NUDGE_IDLE_ROUNDS = 5
_NUDGE_COOLDOWN = 3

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


# ---------------------------------------------------------------------------
# Prompt caching helper
# ---------------------------------------------------------------------------


def _system_with_cache(text: str) -> list[dict[str, Any]]:
    """Wrap a system prompt string in a content block list with cache_control.

    Anthropic prompt caching caches the prefix of the request (system blocks,
    tools, then messages in order).  Marking the system block as ``ephemeral``
    means the system prompt + tool schemas are cached across repeated calls
    with the same prefix — giving a 90% read discount on input tokens.
    """
    return [{'type': 'text', 'text': text, 'cache_control': {'type': 'ephemeral'}}]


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
    evidence_ledger: EvidenceLedger | None,
    final_output: Any,
    idle_count: int,
    idle_threshold: int,
    plan_text: str,  # noqa: ARG001
    *,
    time_remaining: float | None = None,
    output_schema: dict | None = None,
) -> str | None:
    """Consolidated nudge: fires on idle stagnation OR sparse midpoint.

    Enhanced to include specific missing fields and concrete next-action
    guidance based on the agent's current evidence state.
    """
    if final_output is not None:
        return None

    entry_count = len(evidence_ledger.entries) if evidence_ledger else 0
    populated = len(evidence_ledger.populated_fields()) if evidence_ledger else 0
    gap_count = len(evidence_ledger.gaps) if evidence_ledger else 0
    remaining = max_rounds - round_num - 1

    is_idle = idle_count >= idle_threshold
    midpoint = max_rounds // 2
    is_sparse_midpoint = round_num == midpoint and populated < 3  # noqa: PLR2004

    if not is_idle and not is_sparse_midpoint:
        return None

    time_part = (
        f' ({int(time_remaining)}s remaining)' if time_remaining is not None else ''
    )
    reason = 'STAGNATION' if is_idle else 'MIDPOINT CHECK'

    # Build specific missing-fields section from output schema
    missing_fields_section = ''
    if output_schema and evidence_ledger:
        _meta_fields = {
            'confidence_score',
            'requires_human_review',
            'rule_bypass_reasoning',
        }
        required_fields = set(output_schema.get('required', []))
        populated_fields = evidence_ledger.populated_fields()
        missing = required_fields - populated_fields - _meta_fields
        if missing:
            missing_fields_section = (
                f'\n\nMISSING OUTPUT FIELDS ({len(missing)}):\n'
                + '\n'.join(f'  - {f}' for f in sorted(missing))
                + '\nThese required fields have no evidence yet. '
                'Either gather data for them or record gaps.'
            )

    # Build recent evidence summary
    ledger_detail = ''
    if evidence_ledger and evidence_ledger.entries:
        recent_entries = evidence_ledger.entries[-3:]
        ledger_detail = '\n\nRECENT EVIDENCE:\n' + '\n'.join(
            f'  - {e.field_path}: {str(e.value)[:80]}' for e in recent_entries
        )

    # Concrete next-action suggestion
    if is_idle and populated == 0:
        next_action = (
            'Start by calling MCP tools to retrieve document content, '
            'then record findings via update_evidence.'
        )
    elif missing_fields_section:
        next_action = (
            'Focus on the missing fields listed above. If research is '
            'exhausted, produce your final JSON output now.'
        )
    else:
        next_action = (
            'If all research is complete, produce your final JSON output NOW. '
            'Set requires_human_review: true for any remaining gaps.'
        )

    return (
        f'PROGRESS CHECK ({reason}): {remaining} rounds left{time_part}. '
        f'Evidence: {entry_count} entries across {populated} fields, '
        f'{gap_count} gaps.'
        f'{missing_fields_section}'
        f'{ledger_detail}\n\n'
        f'NEXT ACTION: {next_action}'
    )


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
                        items.append(str(item))
                        logger.warning(
                            'Content block serialized via str() fallback (type=%s): %s',
                            type(item).__name__,
                            str(item)[:200],
                        )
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
            if call_budget is not None:
                call_budget.consume()

            _summary_system = (
                'Summarize the search results concisely. '
                'Focus on key findings and values.'
            )
            _summary_model = 'claude-haiku-4-5-20251001'
            _summary_messages = [
                {
                    'role': 'user',
                    'content': (
                        'Summarize these conversation history search '
                        'results:\n\n' + raw_result
                    ),
                }
            ]
            summary_response = _client.messages.create(
                model=_summary_model,
                max_tokens=512,
                system=_system_with_cache(_summary_system),
                messages=_summary_messages,
            )

            if tracer is not None:
                tracer.llm_call(
                    model=_summary_model,
                    prompt=_summary_messages,
                    response=[b.model_dump() for b in summary_response.content],
                    name='conversation-history-summarization',
                    usage=summary_response.usage,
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

    # Case 3: bare JSON object somewhere in the text (prose + JSON)
    # Scan left-to-right so we find the OUTERMOST object first, not a nested
    # inner brace.  rfind('{') was the old approach and it would match e.g.
    # {"G4": "..."} inside a larger {"response_letter": ..., "rule_bypass_reasoning": {"G4": "..."}}.
    search_start = 0
    best: str | None = None
    while search_start < len(cleaned):
        brace_pos = cleaned.find('{', search_start)
        if brace_pos < 0:
            break
        depth = 0
        in_string = False
        escape_next = False
        end_pos = -1
        for i in range(brace_pos, len(cleaned)):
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
                    end_pos = i
                    break
        if end_pos > 0:
            candidate = cleaned[brace_pos : end_pos + 1]
            try:
                _json_mod.loads(candidate)
            except (ValueError, TypeError):
                pass
            else:
                # Return the largest valid JSON object found (first outermost
                # wins; if it doesn't parse, keep scanning for the next '{')
                if best is None or len(candidate) > len(best):
                    # The first valid parse from left is almost always the
                    # outermost object — return immediately.
                    return candidate
        search_start = brace_pos + 1

    if best is not None:
        return best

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
# Output capture fallback chain
# ---------------------------------------------------------------------------


def _capture_output_fallback(final_output: Any) -> Any:
    """Return *final_output* if it is a non-empty dict, else ``None``."""
    if isinstance(final_output, dict) and final_output:
        return final_output
    return None


def _recover_json_output(
    raw_text: Any,
    *,
    output_schema: dict | None = None,
    call_budget: CallBudget | None = None,
    tracer: AgentTracer | None = None,
) -> dict | None:
    """Multi-stage JSON output recovery pipeline.

    Stages:
    1. Already a dict — return directly
    2. Parse as raw JSON string
    3. Strip fenced code blocks and parse
    4. One Haiku LLM call to reformat (last resort)

    Returns a non-empty dict or ``None``.
    """
    if isinstance(raw_text, dict) and raw_text:
        return raw_text

    if not isinstance(raw_text, str) or not raw_text.strip():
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
    cleaned = _strip_json_fences(text)
    try:
        parsed = _json_mod.loads(cleaned)
        if isinstance(parsed, dict) and parsed:
            return parsed
    except (ValueError, TypeError):
        pass

    # Stage 4: LLM reformat (one cheap Haiku call)
    if call_budget is not None and call_budget.remaining > 0:
        try:
            schema_hint = ''
            if output_schema:
                required = output_schema.get('required', [])
                schema_hint = f'\n\nRequired fields: {required}'

            reformat_response = _client.messages.create(
                model='claude-haiku-4-5-20251001',
                max_tokens=4096,
                system=[
                    {
                        'type': 'text',
                        'text': (
                            'Extract the structured data from the following agent '
                            'output and return it as a valid JSON object. Return '
                            'ONLY the JSON object, no commentary.' + schema_hint
                        ),
                    }
                ],
                messages=[{'role': 'user', 'content': text[:8000]}],
            )
            call_budget.consume()

            if tracer is not None:
                tracer.llm_call(
                    model='claude-haiku-4-5-20251001',
                    prompt=[{'role': 'user', 'content': text[:200] + '...'}],
                    response=[b.model_dump() for b in reformat_response.content],
                    name='output-recovery-reformat',
                    usage=reformat_response.usage,
                )

            for blk in reformat_response.content:
                if blk.type == 'text':
                    reformatted = _strip_json_fences(blk.text)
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
    # All fields are guaranteed non-None after merge_frontmatter() in lifecycle.
    fm = skill.frontmatter
    max_tool_rounds = fm.execution.max_tool_rounds
    execution_timeout = fm.execution.timeout_seconds
    max_mcp_calls = fm.execution.max_mcp_calls
    context_budget = fm.execution.context_budget_chars
    checkpoint_interval = fm.execution.checkpoint_interval
    tool_result_limit = fm.execution.tool_result_limit
    reasoning_summary_limit = fm.execution.reasoning_summary_limit
    execute_max_tokens = fm.execution.max_tokens
    error_cb_threshold = fm.execution.error_circuit_breaker_threshold
    max_unproductive = fm.execution.max_unproductive_rounds

    # Nudge config: hardcoded, not per-skill configurable

    tool_schemas = _build_tool_schemas(skill.allowed_tools, mcp_tools)
    _async_get_tools, _async_create_tools = _build_async_pairs(mcp_tools)

    # ---- Build system prompt ------------------------------------------------
    system = skill.instructions
    # Pre-compute cached system blocks — the static portion is identical
    # across all loop iterations so we cache it once and append dynamic
    # suffixes (pinned skills, budget warning) as separate uncached blocks.
    _static_system_blocks = _system_with_cache(system)

    # ---- Build initial user message -----------------------------------------
    user_parts: list[str] = []

    # Resolved context preamble (FIRST so LLM sees it before anything else)
    python_opened_paths: set[str] = set()
    resolved_ctx = _format_resolved_context(
        evidence_ledger, download_manifest, python_opened_paths=python_opened_paths
    )
    if resolved_ctx:
        user_parts.append(resolved_ctx)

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

    # Retry directive: when this is attempt 2+, the agent already has evidence —
    # skip research and go straight to output assembly.
    if prior_attempt_output is not None:
        entry_count = len(evidence_ledger.entries) if evidence_ledger else 0
        gap_count = len(evidence_ledger.gaps) if evidence_ledger else 0
        user_parts.append(
            '## RETRY ATTEMPT — SKIP RESEARCH\n\n'
            '**This is a retry attempt.** You already have substantial evidence '
            f'from the prior attempt ({entry_count} evidence entries, '
            f'{gap_count} gaps recorded). Do NOT repeat research.\n\n'
            'MANDATORY PROTOCOL FOR RETRY ATTEMPTS:\n'
            '1. Do NOT call any search, conversation, or document retrieval MCP '
            'tools. Your evidence ledger already contains the research findings.\n'
            '2. If any specific gaps remain, you may make at most 2 targeted MCP '
            'calls to fill them — no exploratory searching.\n'
            '3. Proceed DIRECTLY to assembling and emitting your final JSON output '
            'using the evidence ledger and scratch pad as your data sources.\n'
            '4. Write the JSON directly as your message text — do NOT use python3 '
            'or bash to construct it.'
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
    _mcp_skipped = False
    step_ledger_entries: list[EvidenceEntry] = []
    step_ledger_gaps: list[UnresolvedGap] = []
    sub_agent_counter: dict = {'count': 0}
    python_call_cache: dict[str, Any] = {}
    download_call_cache: dict[str, Any] = {}
    _last_checkpointed_count = 0  # tracks JSONL incremental append progress
    _last_nudge_rounds: dict[str, int] = {}  # nudge_type → last round fired
    _pinned_skills: list[str] = []  # skills discovered mid-run via lookup_skill
    _async_poll_counts: dict[str, int] = {}  # "get_tool:id" → poll count
    _async_create_rounds: dict[str, int] = {}  # async resource "id" → round created

    # Circuit breaker state (Feature 1)
    _tool_error_streak: dict[str, list[str]] = {}  # tool → consecutive identical errors
    _disabled_tools: set[str] = set()
    _disabled_this_round: set[str] = set()  # tools disabled during current round

    # Stagnation detector state
    _consecutive_unproductive = 0
    _prev_evidence_count = len(evidence_ledger.entries) if evidence_ledger else 0
    _prev_gap_count = len(evidence_ledger.gaps) if evidence_ledger else 0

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

            # ---- Build system blocks (cached static + optional dynamic) ----
            system_blocks: list[dict[str, Any]] = list(_static_system_blocks)
            dynamic_parts: list[str] = []
            if _pinned_skills:
                dynamic_parts.append(
                    '\n\n# Discovered Skills (pinned mid-execution)\n\n'
                    + '\n\n---\n\n'.join(_pinned_skills)
                )
            if call_budget is not None and call_budget.at_warning_threshold:
                dynamic_parts.append(
                    f'\n\nBUDGET WARNING: You have {call_budget.remaining} LLM calls '
                    'remaining. Produce output with available information rather than '
                    'performing additional searches. Set requires_human_review: true '
                    'for any gaps.'
                )
            if dynamic_parts:
                system_blocks.append({'type': 'text', 'text': ''.join(dynamic_parts)})

            # ---- LLM call ---------------------------------------------------
            response = _client.messages.create(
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

                        # Don't cache empty results — allows retry/polling
                        if not _is_empty_tool_output(output):
                            _seen_tool_calls[_call_key] = output
                        _tool_error_streak.pop(block.name, None)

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
                    tracer.tool_call(
                        tool=blk.name,
                        inputs=blk.input,
                        output=output,
                        parent=parent_span,
                    )

                    # Don't cache empty MCP results — allows retry/polling
                    if not _is_empty_tool_output(output):
                        _seen_tool_calls[ck] = output
                    _tool_error_streak.pop(blk.name, None)
                    # Track async creation IDs for poll limiting
                    _batch_inner = mcp_client.strip_mcp_prefix(blk.name)
                    if _batch_inner in _async_create_tools and isinstance(
                        output, (dict, str)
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

                _pending_mcp.clear()

            if not has_tool_use:
                break

            # Feed tool results back into conversation
            messages.append(
                {
                    'role': 'assistant',
                    'content': [b.model_dump() for b in response.content],
                }
            )
            messages.append({'role': 'user', 'content': tool_results})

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
                    evidence_ledger,
                    final_output,
                    _consecutive_unproductive,
                    _NUDGE_IDLE_ROUNDS,
                    plan.plan_text,
                    time_remaining=deadline - time.monotonic(),
                    output_schema=skill.output_schema,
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

            # ---- Stagnation detection ----------------------------------------
            _cur_ev_count = len(evidence_ledger.entries) if evidence_ledger else 0
            _cur_gap_count = len(evidence_ledger.gaps) if evidence_ledger else 0
            _made_progress = (
                _cur_ev_count > _prev_evidence_count
                or _cur_gap_count > _prev_gap_count
                or final_output is not None
            )
            if _made_progress:
                _consecutive_unproductive = 0
                _prev_evidence_count = _cur_ev_count
                _prev_gap_count = _cur_gap_count
            else:
                _consecutive_unproductive += 1

            if _consecutive_unproductive >= max_unproductive:
                logger.warning(
                    'Stagnation detected: %d consecutive unproductive rounds '
                    '— terminating execution early at round %d/%d',
                    _consecutive_unproductive,
                    round_num + 1,
                    max_tool_rounds,
                )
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

        # ---- Merge evidence into the shared ledger --------------------------
        if evidence_ledger is not None:
            for entry in step_ledger_entries:
                evidence_ledger.add_entry(entry)
            for gap in step_ledger_gaps:
                evidence_ledger.add_gap(gap)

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
                final_output = _json_mod.loads(_strip_json_fences(final_output))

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

    step_result = StepResult(
        step_number=step_number,
        success=True,
        output=final_output,
        skipped_mcp=_mcp_skipped,
        ledger_entries=step_ledger_entries,
        ledger_gaps=step_ledger_gaps,
    )

    return [step_result], final_output, budget_exceeded
