from __future__ import annotations

import datetime
import json
import logging
from pathlib import Path
from typing import Any

from app.core.constants import ModelName
from app.schemas.types import CallBudget
from app.services.agent.llm_utils import (
    extract_text,
    system_with_cache,
    traced_llm_call,
)
from app.services.agent.observability import AgentTracer

from .constants import (
    _CONVERSATION_HISTORY_SUBDIR,
    _SEARCH_CONTEXT_CHARS,
    _SEARCH_MAX_RESULTS,
)

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Conversation history persistence helpers
# ---------------------------------------------------------------------------


def _conversation_dir(workspace_dir: str) -> str:
    """Return the path to the conversations subdirectory, creating it if needed."""
    d = Path(workspace_dir) / _CONVERSATION_HISTORY_SUBDIR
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
    return str(Path(_conversation_dir(workspace_dir)) / f'step_{step_number:03d}.{ext}')


def _dump_content_block(block: Any) -> dict:
    """Dump an Anthropic content block, stripping SDK-internal fields.

    The SDK may attach ``parsed_output`` to text blocks (structured output
    parsing).  The API rejects that field when the block is sent back in
    conversation history, so we exclude it here.
    """
    d = block.model_dump() if hasattr(block, 'model_dump') else dict(block)
    d.pop('parsed_output', None)
    return d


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
                    items.append(_dump_content_block(item))
                elif isinstance(item, dict):
                    # Strip parsed_output from dicts too (already-dumped blocks)
                    if 'parsed_output' in item:
                        cleaned = {
                            k: v for k, v in item.items() if k != 'parsed_output'
                        }
                        items.append(cleaned)
                    else:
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
            out['content'] = json.dumps(content.model_dump())
        else:
            try:
                out['content'] = json.dumps(content)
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
    timestamp = datetime.datetime.now(datetime.timezone.utc).isoformat()

    with Path(path).open('a', encoding='utf-8') as f:
        for msg in _serialize_messages(new_messages):
            line = {
                'step_number': step_number,
                'step_description': step_description,
                'timestamp': timestamp,
                **msg,
            }
            f.write(json.dumps(line) + '\n')

    logger.debug(
        'Appended %d messages (total %d) for step %d to %s',
        len(new_messages),
        len(messages),
        step_number,
        path,
    )
    return len(messages)


def _extract_block_text(blk: dict) -> str:  # noqa: PLR0911
    """Extract searchable text from a content block."""
    block_type = blk.get('type', '')
    if block_type == 'text':
        return blk.get('text', '')
    if block_type == 'tool_use':
        return (
            f'Tool: {blk.get("name", "")}\nInput: '
            f'{json.dumps(blk.get("input", {}), default=str)}'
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
            return json.dumps(tc, default=str)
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
        with Path(fpath).open(encoding='utf-8') as f:
            for file_line in f:
                if len(matches) >= budget:
                    break
                raw_line = file_line.strip()
                if not raw_line:
                    continue
                try:
                    entry = json.loads(raw_line)
                except json.JSONDecodeError:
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
        with Path(fpath).open(encoding='utf-8') as f:
            conv = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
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
    conv_dir_path = Path(workspace_dir) / _CONVERSATION_HISTORY_SUBDIR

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
