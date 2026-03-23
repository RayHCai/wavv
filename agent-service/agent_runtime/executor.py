from __future__ import annotations

import hashlib as _hashlib
import json as _json_mod
import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import anthropic

from agent_runtime.dag_scheduler import StepDAG
from agent_runtime.observability import AgentTracer
from agent_runtime.tools import bash, download, file_tools, mcp_client, python_tool
from agent_runtime.tools.docling_utils import extract_docling_text, is_docling_json
from agent_runtime.tools.excel_toolkit_schemas import TOOLKIT_REFERENCE_BLOCK
from shared.constants import ToolName
from shared.types import (
    AgentPlan,
    BudgetExhaustedError,
    CallBudget,
    EvidenceEntry,
    EvidenceLedger,
    ExecutionBudget,
    PlanRevision,
    PlanStep,
    SkillConfig,
    StepAssessment,
    StepResult,
    TaskRequest,
    ToolReasoningStep,
    UnresolvedGap,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

_MAX_TOOL_ROUNDS_BY_COMPLEXITY: dict[str, int] = {
    'low': 10,
    'medium': 15,
    'high': 15,
}
MAX_TOOL_ROUNDS = 10  # default fallback

_CONTEXT_DOC_TRUNCATE_LEN = 12_000
_MAX_MCP_CALLS_PER_STEP = 15
_STEP_SUMMARY_TRUNCATE_LEN = 2000
_REASONING_TRIGGER_ROUND = 3
_MAX_CONV_TOOL_CALLS_PER_STEP = (
    5  # max create_conversation calls per step (allows retries for PARTIAL)
)
_MAX_CONV_CALLS_PER_ATTEMPT = 10  # global per-attempt cap on create_conversation

# Complexity-aware step timeouts (seconds)
_DEFAULT_STEP_TIMEOUTS: dict[str, int] = {
    ToolName.DOWNLOAD: 180,
    ToolName.PYTHON: 60,
    ToolName.BASH: 60,
    ToolName.SPAWN_SUB_AGENT: 300,
}
_DEFAULT_MCP_STEP_TIMEOUT = 180
_DEFAULT_STEP_TIMEOUT = 120


def _resolve_step_timeout(step: PlanStep, budget: ExecutionBudget) -> float:
    """Determine the wall-clock timeout for a step.

    Priority: explicit step timeout > tool-based heuristic > budget default.
    """
    if step.timeout_seconds is not None:
        return float(step.timeout_seconds)
    if step.tool:
        if mcp_client.is_mcp_tool(step.tool):
            return float(_DEFAULT_MCP_STEP_TIMEOUT)
        if step.tool in _DEFAULT_STEP_TIMEOUTS:
            return float(_DEFAULT_STEP_TIMEOUTS[step.tool])
    if budget.step_timeout_seconds > 0:
        return float(budget.step_timeout_seconds)
    return float(_DEFAULT_STEP_TIMEOUT)


# Item 3 (retry-before-replan gate) is implemented in execute() via
# _is_retrieval_failure() + the retry loop wrapping _run_step().


# Item 4 (query deduplication) and Item 7 (per-conversation-tool budget)
# are implemented inline in _run_step() below.

# Near-duplicate query normalisation (Item 4)

_QUERY_FIELD_NAMES = {'message', 'query', 'prompt', 'question', 'text', 'search_query'}

# Inner MCP tool name substrings that indicate a "fetch download URL" call.
# When the requested document is already in the download manifest with a
# valid file on disk, these calls are intercepted and a synthetic result
# is returned so the LLM never issues a redundant download_file call.
_DOWNLOAD_URL_TOOL_PATTERNS = ('download_url',)

_JACCARD_THRESHOLD = 0.7


def _tokenize_query(inputs: dict) -> set[str] | None:
    """Extract and tokenize the query string from conversation/search tool inputs.

    Returns a set of lowercase tokens, or None if no query field found.
    """
    for field in _QUERY_FIELD_NAMES:
        val = inputs.get(field)
        if val and isinstance(val, str):
            return set(val.lower().split())
    return None


def _find_similar_query(
    token_set: set[str],
    seen: dict[frozenset[str], Any],
) -> Any | None:
    """Find a previously-seen query with Jaccard similarity >= threshold.

    Returns the cached result if a similar query exists, otherwise None.
    """
    for cached_tokens, cached_result in seen.items():
        intersection = len(token_set & cached_tokens)
        union = len(token_set | cached_tokens)
        if union > 0 and intersection / union >= _JACCARD_THRESHOLD:
            return cached_result
    return None


# RAG classification tag detection

_RAG_PARTIAL_TAG = '[RAG_PARTIAL]'
_RAG_NOT_FOUND_TAG = '[RAG_NOT_FOUND]'
_MAX_PARTIAL_RETRIES = 2  # max reformulation attempts after a PARTIAL result
_NEAR_IDENTICAL_THRESHOLD = 0.9  # higher Jaccard bar for blocking reformulated queries

# Step-level retry gate for transient retrieval failures
_MAX_RETRIEVAL_RETRIES = 2
_MIN_TABLE_ROWS = 2  # header + at least one data row
_MIN_TOOL_ROUNDS_FOR_RAG_BRIDGE = 2


def _detect_rag_classification(output: Any) -> str | None:
    """Detect the RAG classification tag in a tool output.

    Returns ``'partial'``, ``'not_found'``, or ``None`` (for found / non-RAG outputs).
    """
    text = str(output)
    if _RAG_PARTIAL_TAG in text:
        return 'partial'
    if _RAG_NOT_FOUND_TAG in text:
        return 'not_found'
    return None


def _is_retrieval_failure(result: StepResult) -> bool:
    """Return True if a step failure was caused by a transient retrieval issue.

    Transient failures (MCP timeout, connection error, empty output) benefit
    from step-level retry.  Substantive results (including PARTIAL) are NOT
    retried at the step level — PARTIAL is handled by within-step dedup
    relaxation instead.
    """
    if result.success and result.output is not None:
        return False

    # Explicit error — check for transient retrieval indicators
    if result.error:
        error_lower = result.error.lower()
        retrieval_indicators = (
            'timeout',
            'mcp',
            'connection',
            'unreachable',
            'empty response',
            'did not complete',
        )
        return any(ind in error_lower for ind in retrieval_indicators)

    # No output at all — likely a transient retrieval issue
    if result.output is None or (
        isinstance(result.output, str) and not result.output.strip()
    ):
        return True

    return False


# Tool dispatch registry


def _dispatch_tool(  # noqa: PLR0911
    tool_name: str,
    inputs: dict,
    *,
    task: TaskRequest,
    conv_tool_info: tuple[str, str, str] | None = None,
    download_manifest: Any | None = None,
) -> Any:
    """Route a tool call to the correct implementation.

    Parameters
    ----------
    conv_tool_info:
        ``(create_name, get_name, get_id_param)`` for the async conversation
        tool pair.  When the called tool matches *create_name*, the dispatch
        uses :func:`mcp_client.call_conversation_tool_sync` which polls for
        the completed response automatically.
    """
    if tool_name == ToolName.BASH:
        return bash.run_command(**inputs)

    if tool_name == ToolName.PYTHON:
        code = inputs.get('code', '')
        if not code:
            for key in ('script', 'source', 'source_code', 'python_code'):
                if inputs.get(key):
                    code = inputs[key]
                    break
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

        # Route create_conversation through the synchronous polling wrapper
        # so the agent gets a completed response (Items 1 + 2).
        if conv_tool_info and inner_name == conv_tool_info[0]:
            return mcp_client.call_conversation_tool_sync(
                create_tool_name=conv_tool_info[0],
                get_tool_name=conv_tool_info[1],
                get_id_param=conv_tool_info[2],
                inputs=inputs,
                token=task.auth_token,
            )

        return mcp_client.call_tool(
            tool_name=inner_name,
            inputs=inputs,
            token=task.auth_token,
        )

    if tool_name == ToolName.SPAWN_SUB_AGENT:
        from agent_runtime.sub_agent import spawn_sub_agent

        return spawn_sub_agent(
            parent_task=task,
            system_prompt_id=inputs['system_prompt_id'],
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
    conv_tool_info: tuple[str, str, str] | None = None,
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
                conv_tool_info=conv_tool_info,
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
                conv_tool_info=conv_tool_info,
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


# Smart output summarization

# Limit for tool_result content fed back to the in-step LLM.
_TOOL_RESULT_LIMIT = 100_000  # ~100 KB

# Limit for the condensed summary used in the reasoning step.
_REASONING_SUMMARY_LIMIT = 8_000

# Max chars of prior-attempt JSON to inject into synthesis prompt.
_PRIOR_ATTEMPT_TRUNCATE_LEN = 6_000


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


def _build_tool_schemas(
    allowed_tools: list[str],
    mcp_tools: list[dict] | None = None,
    conv_tool_info: tuple[str, str, str] | None = None,
) -> list[dict]:
    """Return the Anthropic tool schemas for the tools in *allowed_tools*.

    When *conv_tool_info* is provided, the get_conversation tool is filtered
    out of the agent-facing schemas (Item 2) — the polling wrapper handles
    retrieval automatically.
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
        visible_mcp_tools = mcp_tools
        if conv_tool_info:
            get_name = conv_tool_info[1]
            visible_mcp_tools = [t for t in mcp_tools if t.get('name') != get_name]
        schemas.extend(mcp_client.mcp_tools_to_anthropic_schemas(visible_mcp_tools))
    if ToolName.SPAWN_SUB_AGENT in allowed_tools:
        from agent_runtime.sub_agent import (
            TOOL_SCHEMA as _sub_agent_schema,  # noqa: N811
        )

        schemas.append(_sub_agent_schema)

    # Always include the evidence recording tool
    schemas.append(_EVIDENCE_TOOL_SCHEMA)
    return schemas


# Step executor


def _format_context_documents(
    documents: list[dict],
    resolved_resource_ids: set[str] | None = None,
) -> str:
    """Render pre-fetched context documents into a text block for the prompt.

    When *resolved_resource_ids* is provided, documents whose resource_id is
    in that set are collapsed to a one-liner — their content has already been
    extracted into the ESTABLISHED CONTEXT block and the full text is
    suppressed to prevent the LLM from re-reading it.
    """
    if not documents:
        return ''
    parts: list[str] = []
    for i, doc in enumerate(documents, 1):
        resource_id = doc.get('resource_id', f'document-{i}')
        resource_type = doc.get('type', 'unknown')

        # Suppress full content for already-extracted documents (Item 3)
        if resolved_resource_ids and resource_id in resolved_resource_ids:
            parts.append(
                f'[{resource_type}: {resource_id}]\n'
                f'(Content extracted — see ESTABLISHED CONTEXT above. '
                f'Do not re-fetch or re-read this document.)'
            )
            continue

        content = doc.get('content', '')
        if isinstance(content, list | dict):
            import json

            content = json.dumps(content, indent=2)
        content = str(content)
        original_len = len(content)
        if original_len > _CONTEXT_DOC_TRUNCATE_LEN:
            content = content[:_CONTEXT_DOC_TRUNCATE_LEN]
            parts.append(
                f'[{resource_type}: {resource_id}]\n'
                f'[TRUNCATED: original was {original_len:,} chars, '
                f'showing first {_CONTEXT_DOC_TRUNCATE_LEN:,}]\n'
                f'{content}\n... [truncated]'
            )
        else:
            parts.append(f'[{resource_type}: {resource_id}]\n{content}')
    return '\n\n'.join(parts)


# Per-tool-round reasoning

_TOOL_REASONING_SCHEMA: dict = {
    'name': 'tool_reasoning',
    'description': 'Assess what was learned from the tool call results.',
    'input_schema': {
        'type': 'object',
        'required': ['step', 'assessment', 'reasoning'],
        'properties': {
            'step': {'type': 'integer', 'description': 'Current step number'},
            'assessment': {
                'type': 'string',
                'enum': ['sufficient', 'insufficient', 'unexpected'],
                'description': (
                    'sufficient — result is good, continue; '
                    'insufficient — need additional information; '
                    'unexpected — result is surprising and the plan should change'
                ),
            },
            'reasoning': {
                'type': 'string',
                'description': (
                    'What was learned and why the plan does or does not need revision'
                ),
            },
            'plan_revision': {
                'type': ['object', 'null'],
                'properties': {
                    'added_steps': {
                        'type': 'array',
                        'items': {'type': 'string'},
                        'description': 'Descriptions of steps that should be added to the plan',
                    },
                    'removed_steps': {
                        'type': 'array',
                        'items': {'type': 'string'},
                        'description': 'Descriptions of steps that should be removed from the plan',
                    },
                },
            },
        },
    },
}


_ARTIFACT_TOOLS = {
    ToolName.DOWNLOAD,
    'file_excel_read',
    'file_excel_write',
    'file_word_read',
    'file_word_write',
    'file_pdf_read',
}


# Evidence recording tool — lets the LLM store structured findings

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
                    'populates (e.g. "analysis.challenged_amount", '
                    '"calculation_trail.component_values"). Required for '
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


# ---------------------------------------------------------------------------
# Deterministic evidence extraction (Item 1)
# ---------------------------------------------------------------------------

# Non-critical RAG budget cap (Item 5): mcp_required=False steps share this pool
_NON_CRITICAL_CONV_CAP = 3

# Maps short field names (as they appear in tool outputs / reasoning text) →
# canonical dot-path field names in the output schema.
_FIELD_ALIASES: dict[str, str] = {
    'notice_type': 'analysis.notice_type',
    'challenged_amount': 'analysis.challenged_amount',
    'challenged_line_item': 'analysis.challenged_line_item',
    'tax_year': 'analysis.tax_year',
    'response_deadline': 'analysis.response_deadline',
    'source_document_id': 'calculation_trail.source_document_id',
    'sheet': 'calculation_trail.sheet',
    'cell_reference': 'calculation_trail.cell_reference',
    'formula': 'calculation_trail.formula',
    'confidence_score': 'confidence_score',
}

# Regex for `field_name = value` or `field_name: value` patterns in reasoning text.
# Value stops at newline or semicolon (not comma, to allow dollar-amount commas).
_REASONING_FIELD_RE = re.compile(
    r'(' + '|'.join(re.escape(k) for k in _FIELD_ALIASES) + r')'
    r'\s*[=:]\s*([^\n;]{1,200})',
    re.IGNORECASE,
)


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
            fp = _FIELD_ALIASES.get(k.lower()) or (k if '.' in k else None)
            if fp and v is not None:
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
            fp = _FIELD_ALIASES.get(k.lower())
            if fp and v is not None:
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


def _auto_extract_from_reasoning(
    reasoning_text: str, step_number: int
) -> list[EvidenceEntry]:
    """Extract field=value patterns from a ToolReasoningStep.reasoning string.

    The reasoning text is LLM-generated but structured: the LLM tends to write
    "challenged_amount = $X" or "tax_year: 2022" when describing what it found.
    Extracted entries use confidence='medium'.
    """
    entries: list[EvidenceEntry] = []
    for match in _REASONING_FIELD_RE.finditer(reasoning_text):
        short_name = match.group(1).lower()
        raw_value = match.group(2).strip().rstrip('.,;)')
        fp = _FIELD_ALIASES.get(short_name)
        if not fp or not raw_value:
            continue
        # Coerce numeric strings to int/float
        try:
            numeric = float(raw_value.replace(',', '').replace('$', '').strip())
            value: Any = int(numeric) if numeric == int(numeric) else numeric
        except (ValueError, TypeError):
            value = raw_value
        entries.append(
            EvidenceEntry(
                field_path=fp,
                value=value,
                source='tool-reasoning',
                step_number=step_number,
                confidence='medium',
            )
        )
    return entries


# Hard failure detection for python3/bash tools

_EXIT_CODE_TOOLS = {ToolName.PYTHON, ToolName.BASH}
_EXIT_CODE_RE = re.compile(r"'exit_code':\s*(\d+)")
_STDERR_RE = re.compile(r"'stderr':\s*'([^']*)'")


def _detect_hard_tool_failures(tool_calls_summary: list[dict]) -> list[str]:
    """Detect python3/bash calls that returned exit_code != 0.

    Returns a list of human-readable failure descriptions.
    """
    failures: list[str] = []
    for tc in tool_calls_summary:
        tool = tc.get('tool', '')
        if tool not in _EXIT_CODE_TOOLS:
            continue
        result_str = str(tc.get('result', ''))
        match = _EXIT_CODE_RE.search(result_str)
        if match and int(match.group(1)) != 0:
            stderr_match = _STDERR_RE.search(result_str)
            stderr = stderr_match.group(1)[:200] if stderr_match else 'unknown error'
            failures.append(f'{tool} exited with code {match.group(1)}: {stderr}')
    return failures


_NUMERIC_RE = re.compile(r'-?\d[\d,]*\.?\d*')
_EXCEPTION_INDICATORS = (
    'TypeError',
    'ImportError',
    'ModuleNotFoundError',
    'NameError',
    'AttributeError',
    'FileNotFoundError',
    'KeyError',
    'IndexError',
    'ValueError',
    'PermissionError',
    'SyntaxError',
)
_EVIDENCE_TOOL_NAME = 'update_evidence'


def _validate_tool_output(
    tool_calls_summary: list[dict],
    expected_output: dict | None = None,
) -> list[str]:
    """Validate tool outputs programmatically, independent of LLM reasoning.

    Returns a list of validation failure descriptions. Empty means no issues.

    Checks:
    1. Python exception indicators in stdout/stderr
    2. Empty stdout from python3/bash
    3. Expected numeric data presence (when expected_output.type == 'numeric_data')
    4. Expected required fields (when expected_output.required_fields is set)
    """
    failures: list[str] = []

    for tc in tool_calls_summary:
        tool = tc.get('tool', '')
        result_str = str(tc.get('result', ''))

        # Skip evidence recording and cached results
        if tool == _EVIDENCE_TOOL_NAME or '[cached]' in result_str.lower():
            continue

        # Check for Python exception indicators in python3/bash outputs
        if tool in _EXIT_CODE_TOOLS:
            for indicator in _EXCEPTION_INDICATORS:
                if indicator in result_str:
                    snippet = result_str[:200].replace('\n', ' ')
                    failures.append(f'{tool} output contains {indicator}: {snippet}')
                    break

            # Check for empty stdout
            if "'stdout': ''" in result_str or '"stdout": ""' in result_str:
                failures.append(f'{tool} produced empty stdout')

        # Check for empty or None outputs
        if result_str.strip() in ('', 'None', '{}', '[]'):
            failures.append(f'{tool} produced empty output')

    # Check against expected_output contract
    if expected_output:
        failures.extend(_validate_expected_output(tool_calls_summary, expected_output))

    return failures


def _validate_expected_output(
    tool_calls_summary: list[dict],
    expected_output: dict,
) -> list[str]:
    """Check tool outputs against the expected_output contract."""
    failures: list[str] = []
    output_type = expected_output.get('type')
    min_numeric = expected_output.get('min_numeric_values', 0)

    if output_type == 'numeric_data' and min_numeric > 0:
        all_results = ' '.join(
            str(tc.get('result', ''))
            for tc in tool_calls_summary
            if not any(
                ind in str(tc.get('result', '')) for ind in _EXCEPTION_INDICATORS
            )
            and tc.get('tool', '') != _EVIDENCE_TOOL_NAME
        )
        numeric_count = len(_NUMERIC_RE.findall(all_results))
        if numeric_count < min_numeric:
            failures.append(
                f'Expected at least {min_numeric} numeric values but found {numeric_count}'
            )

    required_fields = expected_output.get('required_fields', [])
    if required_fields:
        all_results = ' '.join(str(tc.get('result', '')) for tc in tool_calls_summary)
        for field in required_fields:
            if field.lower() not in all_results.lower():
                failures.append(f'Expected field {field!r} not found in tool outputs')

    return failures


# ---------------------------------------------------------------------------
# RAG-to-programmatic bridging: parse tabular data from RAG chunks
# ---------------------------------------------------------------------------

_MARKDOWN_TABLE_ROW_RE = re.compile(r'^\|(?:[^|]+\|)+\s*$', re.MULTILINE)


def _extract_tables_from_rag(rag_output: str) -> list[list[list[str]]]:
    """Parse markdown tables from RAG response text.

    Returns a list of tables, where each table is a list of rows,
    and each row is a list of cell values (strings).
    """
    tables: list[list[list[str]]] = []
    current_table: list[list[str]] = []

    for raw_line in rag_output.split('\n'):
        stripped = raw_line.strip()
        if stripped.startswith('|') and stripped.endswith('|'):
            cells = [c.strip() for c in stripped.split('|')[1:-1]]
            # Skip separator rows (|---|---|)
            if all(set(c) <= {'-', ':', ' '} for c in cells):
                continue
            current_table.append(cells)
        else:
            if current_table and len(current_table) > 1:
                tables.append(current_table)
            current_table = []

    if current_table and len(current_table) > 1:
        tables.append(current_table)

    return tables


def _tables_contain_numeric_data(tables: list[list[list[str]]]) -> bool:
    """Check if any parsed table contains numeric values."""
    for table in tables:
        for row in table:
            for cell in row:
                cleaned = (
                    cell.replace(',', '')
                    .replace('$', '')
                    .replace('(', '-')
                    .replace(')', '')
                    .strip()
                )
                try:
                    float(cleaned)
                except (ValueError, TypeError):
                    continue
                else:
                    return True
    return False


def _tables_to_evidence_entries(
    tables: list[list[list[str]]],
    step_number: int,
    source: str = 'rag_chunk_table',
) -> list[EvidenceEntry]:
    """Convert parsed markdown tables to EvidenceEntry objects with low confidence."""
    entries: list[EvidenceEntry] = []
    for table_idx, table in enumerate(tables):
        if len(table) < _MIN_TABLE_ROWS:
            continue
        headers = table[0]
        for row in table[1:]:
            for col_idx, cell in enumerate(row):
                cleaned = cell.replace(',', '').replace('$', '').strip()
                try:
                    value = float(cleaned.replace('(', '-').replace(')', ''))
                except (ValueError, TypeError):
                    continue
                label = headers[col_idx] if col_idx < len(headers) else f'col_{col_idx}'
                row_label = row[0] if row else 'row_unknown'
                entries.append(
                    EvidenceEntry(
                        field_path=f'_rag_table.{table_idx}.{row_label}',
                        value=value,
                        source=f'{source}:{label}',
                        step_number=step_number,
                        confidence='low',
                        note='Extracted from RAG chunk markdown table (secondary source)',
                    )
                )
    return entries


def _step_produced_artifact(tool_calls_summary: list[dict]) -> bool:
    """Return True if any tool call in the round produced a tangible artifact.

    Artifacts include downloaded files, extracted Excel/Word/PDF data,
    or generated documents. Steps with artifacts should not trigger re-planning.
    """
    for tc in tool_calls_summary:
        tool = tc.get('tool', '')
        result = str(tc.get('result', ''))
        if tool in _ARTIFACT_TOOLS and 'ERROR' not in result:
            return True
        if mcp_client.is_mcp_tool(tool) and 'download' in result.lower():
            return True
    return False


_DETERMINISTIC_TOOLS = {ToolName.PYTHON, ToolName.DOWNLOAD}


def _check_ledger_coverage(
    step: PlanStep,
    tool_calls_summary: list[dict],
    step_ledger_entries: list[EvidenceEntry] | None,
) -> tuple[str, list[str], bool]:
    """Check if deterministic tool results are covered in the evidence ledger.

    Returns (ledger_coverage_section, uncovered_fields, had_deterministic_success).
    """
    required_fields = (
        step.expected_output.get('required_fields', []) if step.expected_output else []
    )
    if not required_fields or step_ledger_entries is None:
        return '', [], False

    had_deterministic_success = False
    for tc in tool_calls_summary:
        tool = tc.get('tool', '')
        result_str = str(tc.get('result', ''))
        if (
            tool not in _DETERMINISTIC_TOOLS
            or 'ERROR' in result_str
            or '[cached]' in result_str.lower()
        ):
            continue
        if tool == ToolName.PYTHON:
            m = _EXIT_CODE_RE.search(result_str)
            if m and int(m.group(1)) == 0:
                had_deterministic_success = True
                break
        elif result_str.strip() and 'error' not in result_str.lower():
            had_deterministic_success = True
            break

    uncovered_fields: list[str] = []
    if had_deterministic_success:
        covered_paths = {e.field_path for e in step_ledger_entries}
        for req_field in required_fields:
            if not any(
                cp == req_field or cp.startswith(req_field + '.')
                for cp in covered_paths
            ):
                uncovered_fields.append(req_field)

    coverage_section = ''
    if uncovered_fields:
        coverage_section = (
            '\n\n**LEDGER COVERAGE FAILURE**: The computation succeeded but the '
            'evidence ledger does NOT yet contain entries for these required fields:\n'
            + '\n'.join(f'  - {f}' for f in uncovered_fields)
            + '\nYou MUST assess as "insufficient" and set plan_revision to '
            '"call update_evidence to record the results before this step can close."'
        )
    return coverage_section, uncovered_fields, had_deterministic_success


def _apply_reasoning_overrides(
    result: ToolReasoningStep,
    hard_failures: list[str],
    validation_failures: list[str],
    uncovered_fields: list[str],
    had_deterministic_success: bool,
    step: PlanStep,
) -> ToolReasoningStep:
    """Override 'sufficient' assessment based on objective failure signals."""
    if hard_failures and result.assessment == 'sufficient':
        logger.warning(
            'Step %d: overriding tool reasoning "sufficient" → "insufficient" '
            'due to hard tool failure (exit_code != 0)',
            step.step_number,
        )
        return ToolReasoningStep(
            step=result.step,
            assessment='insufficient',
            reasoning=(
                f'OVERRIDE: Tool returned non-zero exit code. '
                f'Original reasoning: {result.reasoning}. '
                f'Failures: {"; ".join(hard_failures)}'
            ),
            plan_revision=result.plan_revision,
        )

    if validation_failures and result.assessment == 'sufficient':
        logger.warning(
            'Step %d: overriding tool reasoning "sufficient" → "insufficient" '
            'due to output validation failures: %s',
            step.step_number,
            validation_failures,
        )
        return ToolReasoningStep(
            step=result.step,
            assessment='insufficient',
            reasoning=(
                f'OVERRIDE: Programmatic validation detected failures. '
                f'Original reasoning: {result.reasoning}. '
                f'Validation failures: {"; ".join(validation_failures)}'
            ),
            plan_revision=result.plan_revision,
        )

    if (
        uncovered_fields
        and had_deterministic_success
        and result.assessment == 'sufficient'
    ):
        logger.warning(
            'Step %d: overriding tool reasoning "sufficient" → "insufficient" '
            'due to ledger coverage gap: %s',
            step.step_number,
            uncovered_fields,
        )
        return ToolReasoningStep(
            step=result.step,
            assessment='insufficient',
            reasoning=(
                f'OVERRIDE: Computation succeeded but required fields are not '
                f'recorded in the evidence ledger: {uncovered_fields}. '
                f'Original reasoning: {result.reasoning}.'
            ),
            plan_revision=PlanRevision(
                added_steps=[
                    'call update_evidence to record the results before this step can close'
                ],
                removed_steps=[],
            ),
        )

    return result


def _reason_after_tool_round(
    step: PlanStep,
    tool_calls_summary: list[dict],
    skill: SkillConfig,
    tracer: AgentTracer,
    parent_span: Any,
    task: TaskRequest | None = None,
    call_budget: CallBudget | None = None,
    step_ledger_entries: list[EvidenceEntry] | None = None,
) -> ToolReasoningStep:
    """Forced LLM reasoning call after a round of tool calls completes."""

    results_text = '\n'.join(
        f'- {tc["tool"]}: {tc["result"]}' for tc in tool_calls_summary
    )

    hard_failures = _detect_hard_tool_failures(tool_calls_summary)
    hard_failure_section = (
        '\n\n**HARD FAILURE SIGNAL**: The following tool calls returned '
        'non-zero exit codes. This is an objective failure — do NOT mark '
        'as "sufficient":\n' + '\n'.join(f'  - {f}' for f in hard_failures)
        if hard_failures
        else ''
    )

    validation_failures = _validate_tool_output(
        tool_calls_summary, step.expected_output
    )
    validation_section = (
        '\n\n**OUTPUT VALIDATION FAILURES**: Programmatic analysis detected '
        'these issues in the tool outputs. These are objective signals — '
        'do NOT mark as "sufficient" if any are present:\n'
        + '\n'.join(f'  - {f}' for f in validation_failures)
        if validation_failures
        else ''
    )

    expected_output_section = (
        '\n\n**EXPECTED OUTPUT CONTRACT**: This step declared the following '
        'expected output:\n'
        f'{_json_mod.dumps(step.expected_output, indent=2)}\n'
        'If the tool results do NOT satisfy this contract (e.g. no numeric '
        'values when min_numeric_values > 0, missing required fields, wrong '
        'output type), you MUST assess as "insufficient".'
        if step.expected_output
        else ''
    )

    (
        ledger_coverage_section,
        _ledger_uncovered_fields,
        _had_deterministic_success,
    ) = _check_ledger_coverage(step, tool_calls_summary, step_ledger_entries)

    messages: list[dict[str, Any]] = [
        {
            'role': 'user',
            'content': (
                f'You just completed tool calls for step {step.step_number}: '
                f'{step.description}\n\n'
                f'Tool results:\n{results_text}\n\n'
                'Assess what was learned. Pay attention to RAG classification tags:\n'
                '- [RAG_PARTIAL] means related content was found but not the specific '
                'value — a reformulated query may succeed.\n'
                '- [RAG_NOT_FOUND] means the data is definitively absent.\n'
                'An "insufficient" assessment is appropriate for [RAG_PARTIAL] when '
                'retries remain; "sufficient" when the result (even partial) provides '
                'enough to proceed.\n\n'
                + hard_failure_section
                + validation_section
                + expected_output_section
                + ledger_coverage_section
                + '\nUse the tool_reasoning tool to respond.'
            ),
        }
    ]

    complexity = task.complexity if task else 'low'
    model = skill.resolve_model('execute', complexity)

    response = _client.messages.create(
        model=model,
        max_tokens=512,
        system=skill.instructions,
        tools=[_TOOL_REASONING_SCHEMA],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name=f'tool-reasoning-step-{step.step_number}',
        parent=parent_span,
    )

    for block in response.content:
        if block.type == 'tool_use' and block.name == 'tool_reasoning':
            data = block.input
            revision = None
            pr = data.get('plan_revision')
            if pr and isinstance(pr, dict):
                revision = PlanRevision(
                    added_steps=pr.get('added_steps', []),
                    removed_steps=pr.get('removed_steps', []),
                )
            result = ToolReasoningStep(
                step=data.get('step', step.step_number),
                assessment=data.get('assessment', 'sufficient'),
                reasoning=data.get('reasoning', ''),
                plan_revision=revision,
            )

            return _apply_reasoning_overrides(
                result,
                hard_failures,
                validation_failures,
                _ledger_uncovered_fields,
                _had_deterministic_success,
                step,
            )

    return ToolReasoningStep(
        step=step.step_number,
        assessment='sufficient',
        reasoning='Model did not produce structured reasoning; defaulting to sufficient.',
    )


# Step executor


def _run_step(  # noqa: PLR0912, PLR0915
    step: PlanStep,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    step_span: Any,
    context_documents: list[dict] | None = None,
    mcp_tools: list[dict] | None = None,
    chunk_tool_info: tuple[str, str] | None = None,
    conv_tool_info: tuple[str, str, str] | None = None,
    sub_agent_counter: dict | None = None,
    prior_step_summaries: list[str] | None = None,
    is_final_step: bool = False,
    call_budget: CallBudget | None = None,
    attempt_conv_counter: dict | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    download_manifest: Any | None = None,
    python_call_cache: dict | None = None,
    python_opened_paths: set | None = None,
    non_critical_conv_counter: dict | None = None,
    download_call_cache: dict | None = None,
    attempt_rag_query_cache: dict | None = None,
    attempt_rag_query_lock: threading.Lock | None = None,
) -> StepResult:
    tool_schemas = _build_tool_schemas(skill.allowed_tools, mcp_tools, conv_tool_info)
    system = (
        f'{skill.instructions}\n\n'
        '## Tool usage rules\n\n'
        'All application resources (documents, tasks, projects) are accessed '
        'exclusively through the MCP tools (prefixed with `mcp_`). Never '
        'construct direct HTTP URLs to resource endpoints — they do not exist.\n\n'
        '## Document handling strategy\n\n'
        'Choose the right approach based on your goal:\n\n'
        '1. **Understanding document content** (summarizing, extracting info, '
        'answering questions about a PDF, Word doc, or other file):\n'
        '   → Use the MCP OCR / document-reading tools (mcp_-prefixed). '
        'These return the text content of the document and are the fastest '
        'way to read and comprehend it.\n\n'
        '2. **Manipulating or producing a file** (editing cells in a '
        'spreadsheet, generating a new Excel/Word file, transforming data '
        'between formats):\n'
        '   → First use download_file to retrieve the actual file from its '
        'download URL (e.g. a pre-signed S3 link obtained via an mcp_ tool). '
        'Then use the local file tools (file_excel_read, file_excel_write, '
        'file_word_read, file_word_write, file_pdf_read) to read or write '
        'the file directly. This preserves full structure and formatting '
        'that OCR cannot capture — especially important for Excel '
        'spreadsheets with formulas, multiple sheets, or structured data.\n\n'
        'In short: OCR routes for reading/understanding, download + file '
        'tools for manipulation.\n\n'
        '3. **Processing Docling JSON** (when you load a `.json` file '
        'produced by Docling or an OCR pipeline):\n'
        '   → The raw JSON contains deeply nested schema metadata, '
        'provenance info, and structural wrappers that are NOT useful for '
        'analysis and will bloat tool output. Always extract only the '
        '"text" field values from the document body. Example:\n'
        '   ```python\n'
        '   import json\n'
        '   def extract_text(node):\n'
        '       texts = []\n'
        '       if isinstance(node, dict):\n'
        '           if "text" in node and node["text"].strip():\n'
        '               texts.append(node["text"].strip())\n'
        '           for v in node.values():\n'
        '               texts.extend(extract_text(v))\n'
        '       elif isinstance(node, list):\n'
        '           for item in node:\n'
        '               texts.extend(extract_text(item))\n'
        '       return texts\n'
        '   with open("file.json") as f:\n'
        '       doc = json.load(f)\n'
        '   content = "\\n".join(extract_text(doc))\n'
        '   print(content)\n'
        '   ```\n'
        '   Never print the raw Docling JSON — it will be truncated and '
        'the useful content will be lost.\n\n'
        '## Direct tool calls — not sub-agents — for research\n\n'
        'Call search and research MCP tools directly (mcp_-prefixed) in '
        'your current step. Do NOT spawn a sub-agent for simple searches or '
        'document lookups. Sub-agents are ONLY for tasks requiring a '
        'distinctly different role (e.g. drafting vs. analysis).\n\n'
        '## Retrieval strategy — graduated retry\n\n'
        'RAG responses are tagged with one of three classifications:\n\n'
        '1. **[RAG_NOT_FOUND]** — The documents do not contain this information '
        'at all. Action: Do NOT retry. Accept the result, flag in '
        '`missing_documents`, set `requires_human_review: true`.\n\n'
        '2. **[RAG_PARTIAL]** — Related content was found but not the specific '
        'value requested. Action: You may retry UP TO 2 MORE TIMES with a '
        'genuinely different query:\n'
        '   - Try different terminology (e.g. "state additions" vs "modifications")\n'
        '   - Try a broader scope (entity name only, without jurisdiction)\n'
        '   - Try a narrower scope (add specific schedule or line reference)\n'
        '   - Try a different tool if available (structured search vs chat)\n'
        '   After 2 reformulation attempts, if still not found, treat as missing.\n\n'
        '3. **No tag (FOUND)** — The response contains the requested information. '
        'Action: Use it directly. No retry needed.\n\n'
        'IMPORTANT: When retrying after [RAG_PARTIAL], your new query MUST be '
        'substantially different from the previous one. Simply rephrasing with '
        'synonyms is not sufficient — change the search dimensions (entity, '
        'jurisdiction, form, period) or the query structure.\n\n'
        'If a response contains both relevant context AND a partial-not-found '
        'signal, extract whatever information IS present before retrying for '
        'the missing piece.\n\n'
        '## Chat / conversation tools\n\n'
        'Conversation creation tools (e.g. create_conversation) return the '
        'completed response automatically — polling is handled for you. '
        'You do NOT need to call a separate get/retrieve tool; just call the '
        'creation tool and use the response directly.\n'
        'Conversation responses are classified automatically:\n'
        '- `[RAG_NOT_FOUND]` = no relevant content at all. Do NOT retry.\n'
        '- `[RAG_PARTIAL]` = related content found but specific value missing. '
        'You may retry with a substantially different query (up to 2 retries).\n'
        '- No tag = found. Use the response directly.\n\n'
        '## RAG citation resolution (automatic)\n\n'
        'Chat/RAG responses contain citations in `[ID: <chunk_id>]` format. '
        + (
            f'These chunks are **automatically resolved** via the '
            f'`{chunk_tool_info[0]}` tool — the full source text for each '
            f'cited chunk is appended to the tool result under '
            f'"Resolved source document chunks". Use this resolved content '
            f'directly for grounded analysis. You do NOT need to manually '
            f'call `{chunk_tool_info[0]}` for reading chunk text — it happens '
            f'automatically after every MCP tool response.\n\n'
            f'**IMPORTANT — auto-resolution provides chunk text only, not '
            f'file access.** When you need to programmatically process the '
            f'actual source file (e.g. read an Excel spreadsheet, parse '
            f'structured data, extract formulas or multi-sheet content), the '
            f'auto-resolved chunk text is NOT sufficient. You must bridge '
            f'from the chunk to the downloadable document:\n'
            f'1. Check the resolved chunk output for "parent document: <id>" '
            f'annotations. If not present, call a chunk detail/metadata tool '
            f'with the chunk ID to obtain the parent document ID.\n'
            f'2. Use the parent document ID with the appropriate MCP download '
            f'URL tool (e.g. get_document_ocr_download_url) to get a '
            f'pre-signed URL.\n'
            f'3. Call `download_file` with that URL to retrieve the file.\n'
            f'4. Use the appropriate file tool (file_excel_read, '
            f'file_word_read, file_pdf_read) to process the downloaded file.\n\n'
            f'Do NOT treat RAG chunk text as a substitute for the actual file '
            f'when the task requires precise numeric data, formulas, or '
            f'multi-sheet Excel analysis.'
            if chunk_tool_info
            else 'If a chunk retrieval tool is available, these chunks are '
            '**automatically resolved** — the full source text for each '
            'cited chunk is appended to the tool result under '
            '"Resolved source document chunks". Use this resolved content '
            'directly for grounded analysis.\n\n'
            '**IMPORTANT — auto-resolution provides chunk text only, not '
            'file access.** When you need to programmatically process the '
            'actual source file (e.g. read an Excel spreadsheet, parse '
            'structured data), you must bridge from the chunk to the '
            'downloadable document:\n'
            '1. Call a chunk detail/metadata tool with the chunk ID to '
            'obtain the parent document ID.\n'
            '2. Use that ID with the appropriate MCP download URL tool to '
            'get a pre-signed URL.\n'
            '3. Call `download_file` with that URL to retrieve the file.\n'
            '4. Use the appropriate file tool to process the downloaded file.'
        )
        + '\n\n## Evidence recording\n\n'
        'After each tool call that extracts a value relevant to the output '
        'schema, call `update_evidence` with action="add_entry" to record '
        'the finding. Map each finding to its output schema field path (e.g. '
        '"analysis.challenged_amount", "calculation_trail.cell_reference"). '
        'Include the source (document ID, cell reference, file path).\n\n'
        'When a search fails to find needed information (especially after '
        '[RAG_NOT_FOUND] or exhausted retries), call `update_evidence` with '
        'action="add_gap" to record what was missing and what queries you '
        'tried. This builds a structured evidence trail that grounds the '
        'final output — values recorded here WILL appear in the output.\n\n'
        'When you download or reference a document, call `update_evidence` '
        'with action="add_document_ref" to record the document ID or path.\n\n'
        'IMPORTANT: Record evidence AS YOU GO — do not wait until the end '
        'of the step. Every extracted dollar amount, date, entity name, '
        'cell reference, or statutory citation should be recorded immediately.'
    )

    # Inject Excel toolkit API reference so the executor knows exact signatures
    if ToolName.PYTHON in skill.allowed_tools:
        system += '\n\n' + TOOLKIT_REFERENCE_BLOCK
        system += (
            '\n\n## Excel column identification — fallback strategy\n\n'
            'When `fuzzy_match_header` returns no matches for a column search:\n'
            '1. Call `cell_range(path, sheet, "A1:AZ15")` to read the raw header '
            'area (rows 1-15, columns A through AZ).\n'
            '2. Inspect the output to identify which row contains the actual column '
            'labels and what exact text they use (e.g. two-letter state abbreviations '
            'in row 8, full state names in row 9).\n'
            '3. Retry `fuzzy_match_header` with the explicit `header_row` parameter '
            'set to the correct row number (e.g. `header_row=8`).\n'
            'Do NOT give up after a single failed `fuzzy_match_header` call — the '
            'auto-scan covers common layouts, but a direct range read is the definitive '
            'way to discover non-standard header positions.'
        )

    # Initialize step-local evidence accumulators
    step_ledger_entries: list[EvidenceEntry] = []
    step_ledger_gaps: list[UnresolvedGap] = []

    # Build user message — include pre-fetched document content when available
    user_parts: list[str] = [
        f'Execute step {step.step_number}: {step.description}',
        f'Context: {task.input_context}',
    ]

    # Compute which context docs are already fully extracted so their full content
    # can be suppressed in the context block (Item 3).
    resolved_resource_ids: set[str] = set()
    if evidence_ledger:
        for _e in evidence_ledger.entries:
            if _e.source.startswith('context:'):
                resolved_resource_ids.add(_e.source[len('context:') :])
            for _doc in context_documents or []:
                _rid = _doc.get('resource_id', '')
                if _rid and _rid in _e.source:
                    resolved_resource_ids.add(_rid)

    # Inject resolved-context preamble FIRST so the LLM sees it before anything else.
    # This block contains already-extracted values and already-downloaded file paths,
    # making it architecturally impossible to conclude a re-download or re-parse is needed.
    resolved_ctx = _format_resolved_context(
        evidence_ledger, download_manifest, python_opened_paths=python_opened_paths
    )
    if resolved_ctx:
        user_parts.append(resolved_ctx)

    context_text = _format_context_documents(
        context_documents or [], resolved_resource_ids=resolved_resource_ids
    )
    if context_text:
        user_parts.append(
            'The following document content has already been retrieved and '
            'is provided below. Use this content directly for analysis — do '
            'not re-fetch or re-download these documents unless you need the '
            'raw file for manipulation (e.g. editing an Excel spreadsheet).\n\n'
            + context_text
        )

    # Inject results from prior steps so the agent doesn't repeat work
    if prior_step_summaries:
        user_parts.append(
            '## Results from prior steps\n\n'
            'The following steps have already been completed. Do NOT repeat '
            'actions that were already performed (e.g. do not re-download a '
            'file that was already downloaded). Build on these results.\n\n'
            + '\n\n'.join(prior_step_summaries)
        )

    # Inject accumulated evidence (full ledger) so the agent knows gaps to fill
    if evidence_ledger is not None and (
        evidence_ledger.entries or evidence_ledger.gaps
    ):
        ledger_text = evidence_ledger.to_summary()
        user_parts.append(
            '## Full evidence ledger\n\n'
            'Complete record of all findings and gaps across prior steps. '
            'Focus on filling the gaps — do NOT re-extract values already '
            'listed in the ESTABLISHED CONTEXT block above.\n\n' + ledger_text
        )

    # On the final step, enforce structured output
    if is_final_step and skill.output_schema:
        import json

        user_parts.append(
            '## IMPORTANT: Final output requirement\n\n'
            'This is the FINAL step. Your text response MUST be a valid JSON '
            'object matching the required output schema. Do NOT output prose, '
            'commentary, or partial results — output ONLY the JSON object.\n\n'
            f'Required schema:\n```json\n{json.dumps(skill.output_schema, indent=2)}\n```'
        )

    messages: list[dict[str, Any]] = [
        {
            'role': 'user',
            'content': '\n\n'.join(user_parts),
        }
    ]

    budget: ExecutionBudget = skill.execution_budget
    final_output: Any = None
    last_tool_output: Any = None  # actual content from the last successful tool call
    reasoning_steps: list[ToolReasoningStep] = []
    counter = sub_agent_counter or {'count': 0}
    tool_round = 0
    # Track tool calls to detect exact duplicates (tool_name + serialized inputs)
    _seen_tool_calls: dict[str, Any] = {}
    # Near-duplicate query cache: normalised query → cached result
    _seen_queries: dict[frozenset[str], Any] = {}
    # Track reformulation retries for PARTIAL results per normalised query
    _partial_retry_counts: dict[frozenset[str], int] = {}
    # Per-tool invocation counter (conversation tool budget)
    _conv_tool_calls = 0
    # Blunt safety net: total MCP calls per step
    _mcp_calls_this_step = 0
    _mcp_skipped = False
    _llm_calls_this_step = 0
    _max_llm_this_step = step.max_llm_calls  # None means unlimited
    step_timeout = _resolve_step_timeout(step, budget)
    step_deadline = (
        time.monotonic() + step_timeout if step_timeout > 0 else float('inf')
    )

    exec_model = skill.resolve_model('execute', task.complexity)
    max_rounds = _MAX_TOOL_ROUNDS_BY_COMPLEXITY.get(task.complexity, MAX_TOOL_ROUNDS)

    for _ in range(max_rounds):
        if time.monotonic() > step_deadline:
            logger.warning(
                'Step %d exceeded wall-clock timeout (%.0fs) — returning partial result',
                step.step_number,
                step_timeout,
            )
            break

        # Inject budget warning into system prompt when nearing limit
        active_system = system
        if call_budget is not None and call_budget.at_warning_threshold:
            active_system += (
                f'\n\nBUDGET WARNING: You have {call_budget.remaining} LLM calls '
                'remaining. Produce output with available information rather than '
                'performing additional searches. Set requires_human_review: true '
                'for any gaps.'
            )

        response = _client.messages.create(
            model=exec_model,
            max_tokens=2048,
            system=active_system,
            tools=tool_schemas,
            messages=messages,
        )

        if call_budget is not None:
            call_budget.consume()
        _llm_calls_this_step += 1

        tracer.llm_call(
            model=exec_model,
            prompt=messages,
            response=[b.model_dump() for b in response.content],
            name=f'step-{step.step_number}',
            parent=step_span,
        )

        # Collect all tool calls in this turn
        tool_results = []
        tool_calls_summary: list[dict] = []
        has_tool_use = False
        round_had_error = False
        # Deferred MCP dispatch batch: (block, call_key) tuples
        _pending_mcp: list[tuple[Any, str]] = []

        for block in response.content:
            if block.type == 'tool_use':
                has_tool_use = True

                # --- Evidence recording tool (handled locally, no dispatch) ---
                if block.name == _EVIDENCE_TOOL_NAME:
                    action = block.input.get('action')
                    if action == 'add_entry':
                        entry = EvidenceEntry(
                            field_path=block.input.get('field_path', ''),
                            value=block.input.get('value'),
                            source=block.input.get('source', 'unknown'),
                            step_number=step.step_number,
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
                            step_number=step.step_number,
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
                                step_number=step.step_number,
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

                # --- Sub-agent budget guard ---
                if block.name == ToolName.SPAWN_SUB_AGENT:
                    if counter['count'] >= budget.max_sub_agents:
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
                        round_had_error = True
                        continue
                    counter['count'] += 1

                # --- Per-step MCP call safety net ---
                if mcp_client.is_mcp_tool(block.name):
                    _mcp_calls_this_step += 1
                    if _mcp_calls_this_step > _MAX_MCP_CALLS_PER_STEP:
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    f'MCP CALL LIMIT: You have made {_MAX_MCP_CALLS_PER_STEP} '
                                    'MCP calls in this step. Proceed with the information '
                                    'you already have. Set requires_human_review: true for '
                                    'any gaps.'
                                ),
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'BLOCKED: per-step MCP call limit exceeded',
                            }
                        )
                        round_had_error = True
                        continue

                # --- Duplicate tool call detection ---
                import json as _json

                _call_key = f'{block.name}:{_json.dumps(block.input, sort_keys=True, default=str)}'
                if _call_key in _seen_tool_calls:
                    cached = _seen_tool_calls[_call_key]
                    logger.info(
                        'Step %d: returning cached result for duplicate %s call',
                        step.step_number,
                        block.name,
                    )
                    output = cached
                    output_str = str(output)
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                '[Cached — this exact tool call was already executed '
                                'in this step. Using the previous result.]\n\n'
                                + _summarize_large_output(
                                    output_str, _TOOL_RESULT_LIMIT
                                )
                            ),
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': f'[cached] {_summarize_large_output(output_str, _REASONING_SUMMARY_LIMIT)}',
                        }
                    )
                    continue

                # --- Near-duplicate query detection for conversation/search tools ---
                if mcp_client.is_mcp_tool(block.name) and conv_tool_info:
                    inner_name = mcp_client.strip_mcp_prefix(block.name)
                    if inner_name == conv_tool_info[0]:
                        # Non-critical step RAG cap (Item 5): mcp_required=False steps
                        # share a lower pool so they cannot starve critical-path steps.
                        if (
                            not step.mcp_required
                            and non_critical_conv_counter is not None
                        ):
                            non_critical_conv_counter['count'] += 1
                            if (
                                non_critical_conv_counter['count']
                                > _NON_CRITICAL_CONV_CAP
                            ):
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            f'NON-CRITICAL RAG CAP: This step '
                                            f'(mcp_required=false) has consumed its share '
                                            f'of the RAG budget ({_NON_CRITICAL_CONV_CAP} '
                                            'calls). Reserve remaining budget for critical '
                                            'steps. Proceed with available data — set '
                                            'requires_human_review: true for any gaps.'
                                        ),
                                        'is_error': True,
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': 'BLOCKED: non-critical RAG cap exceeded',
                                    }
                                )
                                round_had_error = True
                                continue

                        # Per-attempt conversation budget (global across all steps).
                        # Non-critical steps are capped at a soft limit that reserves
                        # budget for critical-path steps (change 5).
                        if attempt_conv_counter is not None:
                            attempt_conv_counter['count'] += 1
                            _eff_limit = (
                                attempt_conv_counter.get(
                                    'non_critical_limit', _MAX_CONV_CALLS_PER_ATTEMPT
                                )
                                if not step.mcp_required
                                else _MAX_CONV_CALLS_PER_ATTEMPT
                            )
                            if attempt_conv_counter['count'] > _eff_limit:
                                _budget_reason = (
                                    f'non-critical step soft limit ({_eff_limit})'
                                    if not step.mcp_required
                                    else f'attempt limit ({_MAX_CONV_CALLS_PER_ATTEMPT})'
                                )
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            f'RAG BUDGET EXHAUSTED: You have reached the '
                                            f'{_budget_reason} for conversation calls. '
                                            'Proceed with the information already gathered. '
                                            'Set requires_human_review: true for any gaps '
                                            'and list missing items in missing_documents.'
                                        ),
                                        'is_error': True,
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': 'BLOCKED: per-attempt RAG budget exhausted',
                                    }
                                )
                                round_had_error = True
                                continue

                        # Per-conversation-tool budget (per step)
                        _conv_tool_calls += 1
                        if _conv_tool_calls > _MAX_CONV_TOOL_CALLS_PER_STEP:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'CONVERSATION LIMIT: You have created '
                                        f'{_MAX_CONV_TOOL_CALLS_PER_STEP} conversations '
                                        'in this step. The documents do not contain the '
                                        'information you are looking for. Proceed with '
                                        'available data — set requires_human_review: true '
                                        'and list missing items in missing_documents.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'BLOCKED: per-step conversation limit exceeded',
                                }
                            )
                            round_had_error = True
                            continue

                        # Near-duplicate query check (Jaccard similarity)
                        _query_tokens = _tokenize_query(block.input)
                        _cached_q = (
                            _find_similar_query(_query_tokens, _seen_queries)
                            if _query_tokens
                            else None
                        )
                        if _cached_q is not None:
                            # Check if the cached result was PARTIAL — if so,
                            # allow a reformulated query through (up to
                            # _MAX_PARTIAL_RETRIES times) as long as the new
                            # query is not near-identical (Jaccard >= 0.9).
                            cached_classification = _detect_rag_classification(
                                _cached_q
                            )
                            _allow_retry = False

                            if cached_classification == 'partial' and _query_tokens:
                                frozen = frozenset(_query_tokens)
                                retries_used = _partial_retry_counts.get(frozen, 0)
                                if retries_used < _MAX_PARTIAL_RETRIES:
                                    # Ensure the new query is actually different
                                    is_near_identical = False
                                    for seen_tokens in _seen_queries:
                                        inter = len(_query_tokens & seen_tokens)
                                        union = len(_query_tokens | seen_tokens)
                                        if (
                                            union > 0
                                            and inter / union
                                            >= _NEAR_IDENTICAL_THRESHOLD
                                        ):
                                            is_near_identical = True
                                            break
                                    if not is_near_identical:
                                        _partial_retry_counts[frozen] = retries_used + 1
                                        logger.info(
                                            'Step %d: allowing reformulated query for '
                                            'PARTIAL result (retry %d/%d)',
                                            step.step_number,
                                            retries_used + 1,
                                            _MAX_PARTIAL_RETRIES,
                                        )
                                        _allow_retry = True

                            if not _allow_retry:
                                cached_q = _cached_q
                                logger.info(
                                    'Step %d: similar query detected (Jaccard >= %.1f) '
                                    'for %s — returning cached result',
                                    step.step_number,
                                    _JACCARD_THRESHOLD,
                                    block.name,
                                )
                                output = cached_q
                                output_str = str(output)
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            '[Near-duplicate query — returning cached result '
                                            'from a previous conversation with equivalent '
                                            'search terms. Do NOT retry with rephrased '
                                            'queries.]\n\n'
                                            + _summarize_large_output(
                                                output_str, _TOOL_RESULT_LIMIT
                                            )
                                        ),
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': f'[near-dup cached] {_summarize_large_output(output_str, _REASONING_SUMMARY_LIMIT)}',
                                    }
                                )
                                continue

                        # Attempt-level cache check (cross-step / cross-parallel-step).
                        # Fires only on step-level cache miss (_cached_q is None).
                        # PARTIAL results are allowed through — different steps may
                        # surface the value with different context or reformulations.
                        if (
                            _cached_q is None
                            and _query_tokens
                            and attempt_rag_query_cache is not None
                        ):
                            if attempt_rag_query_lock is not None:
                                with attempt_rag_query_lock:
                                    _attempt_hit = _find_similar_query(
                                        _query_tokens, attempt_rag_query_cache
                                    )
                            else:
                                _attempt_hit = _find_similar_query(
                                    _query_tokens, attempt_rag_query_cache
                                )
                            if (
                                _attempt_hit is not None
                                and _detect_rag_classification(_attempt_hit)
                                != 'partial'
                            ):
                                logger.info(
                                    'Step %d: attempt-level cache hit for %s '
                                    '(Jaccard >= %.1f)',
                                    step.step_number,
                                    block.name,
                                    _JACCARD_THRESHOLD,
                                )
                                _ah_str = str(_attempt_hit)
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': (
                                            '[Near-duplicate query — returning cached result '
                                            'from a prior step in this attempt with equivalent '
                                            'search terms. Do NOT retry with rephrased '
                                            'queries.]\n\n'
                                            + _summarize_large_output(
                                                _ah_str, _TOOL_RESULT_LIMIT
                                            )
                                        ),
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': f'[attempt-cached] {_summarize_large_output(_ah_str, _REASONING_SUMMARY_LIMIT)}',
                                    }
                                )
                                continue

                # --- Dispatch: defer MCP tools for parallel batching ---
                if mcp_client.is_mcp_tool(block.name):
                    # --- Manifest intercept: skip download-URL fetch for cached docs ---
                    # When the LLM asks for the download URL of a document that is
                    # already on disk, intercept the MCP call and inject a synthetic
                    # result pointing at the existing file.  The LLM receives the
                    # local path and skips the redundant download_file call entirely.
                    if download_manifest is not None:
                        _mcp_inner = mcp_client.strip_mcp_prefix(block.name)
                        if any(p in _mcp_inner for p in _DOWNLOAD_URL_TOOL_PATTERNS):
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
                                        'Step %d: manifest intercept for %s '
                                        '(doc_id=%s) → %s',
                                        step.step_number,
                                        block.name,
                                        _doc_id_val,
                                        _manifest_hit.path,
                                    )
                                    _intercept_content = (
                                        f'File already available at {_manifest_hit.path!r}. '
                                        f'The document was downloaded in a prior step.\n'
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
                                            'result': (
                                                f'[manifest-intercept] {_manifest_hit.path}'
                                            ),
                                        }
                                    )
                                    _mcp_calls_this_step -= (
                                        1  # intercept; call never happened
                                    )
                                    continue
                    _pending_mcp.append((block, _call_key))
                    continue

                # --- Cross-step download_file cache check ---
                # Identical download calls (same URL + filename) across steps
                # return the cached result without re-executing. The download
                # manifest deduplicates the actual file I/O, but this cache
                # saves the tool round entirely.
                if (
                    block.name == ToolName.DOWNLOAD
                    and download_call_cache is not None
                    and _call_key in download_call_cache
                ):
                    logger.info(
                        'Step %d: download_file cross-step cache hit', step.step_number
                    )
                    output = download_call_cache[_call_key]
                    _seen_tool_calls[_call_key] = output
                    last_tool_output = output
                    output_str = str(output)
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                '[Cross-step cache hit — identical download_file call '
                                'already ran in a prior step]\n\n'
                                + _summarize_large_output(
                                    output_str, _TOOL_RESULT_LIMIT
                                )
                            ),
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': _summarize_large_output(
                                output_str, _REASONING_SUMMARY_LIMIT
                            ),
                        }
                    )
                    step_ledger_entries.extend(
                        _auto_extract_evidence(
                            block.name,
                            block.input,
                            output,
                            step.step_number,
                            f'{block.name}:step{step.step_number}:cached',
                        )
                    )
                    continue

                # --- Cross-step python3 cache check (Item 2a) ---
                # Identical scripts across steps return the cached result without
                # spawning a new subprocess.
                if block.name == ToolName.PYTHON and python_call_cache is not None:
                    _py_code = block.input.get('code', '') or block.input.get(
                        'script', ''
                    )
                    _py_hash = _hashlib.sha256(_py_code.encode()).hexdigest()
                    if _py_hash in python_call_cache:
                        logger.info(
                            'Step %d: python3 cross-step cache hit', step.step_number
                        )
                        output = python_call_cache[_py_hash]
                        _seen_tool_calls[_call_key] = output
                        last_tool_output = output
                        output_str = str(output)
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    '[Cross-step cache hit — identical script already ran]\n\n'
                                    + _summarize_large_output(
                                        output_str, _TOOL_RESULT_LIMIT
                                    )
                                ),
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': _summarize_large_output(
                                    output_str, _REASONING_SUMMARY_LIMIT
                                ),
                            }
                        )
                        step_ledger_entries.extend(
                            _auto_extract_evidence(
                                block.name,
                                block.input,
                                output,
                                step.step_number,
                                f'{block.name}:step{step.step_number}:cached',
                            )
                        )
                        continue

                # --- Dispatch non-MCP tools immediately (sequential) ---
                try:
                    with tracer.tool_span(
                        block.name, block.input, parent=step_span
                    ) as _ts:
                        output = _dispatch_tool(
                            block.name,
                            block.input,
                            task=task,
                            conv_tool_info=conv_tool_info,
                            download_manifest=download_manifest,
                        )
                        _ts.set_output(output)

                    _seen_tool_calls[_call_key] = output

                    # Store result in cross-step download_file cache
                    if (
                        block.name == ToolName.DOWNLOAD
                        and download_call_cache is not None
                    ):
                        download_call_cache[_call_key] = output

                    # Store result in cross-step python3 cache (Item 2a)
                    if block.name == ToolName.PYTHON and python_call_cache is not None:
                        _py_code = block.input.get('code', '') or block.input.get(
                            'script', ''
                        )
                        python_call_cache[
                            _hashlib.sha256(_py_code.encode()).hexdigest()
                        ] = output

                    # Track which manifest files this python3 call opened (Item 4)
                    if (
                        block.name == ToolName.PYTHON
                        and python_opened_paths is not None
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
                        output_str, _TOOL_RESULT_LIMIT
                    )
                    if len(output_str) > _TOOL_RESULT_LIMIT:
                        result_content = (
                            f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                            f'showing first {_TOOL_RESULT_LIMIT:,}]\n' + result_content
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
                                output_str, _REASONING_SUMMARY_LIMIT
                            ),
                        }
                    )
                    # Auto-extract evidence from tool result (Item 1, Hook 1)
                    step_ledger_entries.extend(
                        _auto_extract_evidence(
                            block.name,
                            block.input,
                            output,
                            step.step_number,
                            f'{block.name}:step{step.step_number}',
                        )
                    )
                except Exception as exc:
                    tracer.tool_call(
                        tool=block.name,
                        inputs=block.input,
                        output=None,
                        error=str(exc),
                        parent=step_span,
                    )
                    round_had_error = True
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
            has_tool_use = True  # batch counts as tool use
            batch_calls = [(blk.name, blk.input, blk.id) for blk, _ in _pending_mcp]
            batch_keys = {blk.id: ck for blk, ck in _pending_mcp}
            batch_blocks = {blk.id: blk for blk, _ in _pending_mcp}

            batch_results = _dispatch_mcp_batch_sync(
                batch_calls,
                task=task,
                conv_tool_info=conv_tool_info,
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
                        parent=step_span,
                    )
                    if not step.mcp_required:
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
                    else:
                        round_had_error = True
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block_id,
                                'content': f'ERROR: {err}',
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': blk.name,
                                'result': f'ERROR: {err}',
                            }
                        )
                    continue

                # Post-dispatch processing: chunk resolution, caching
                output = raw_output
                tracer.tool_call(
                    tool=blk.name,
                    inputs=blk.input,
                    output=output,
                    parent=step_span,
                )

                inner_tool = mcp_client.strip_mcp_prefix(blk.name)
                _chunk_tool_name = chunk_tool_info[0] if chunk_tool_info else None
                if inner_tool != _chunk_tool_name:
                    chunk_ids = mcp_client.extract_chunk_ids(output)
                    if chunk_ids and chunk_tool_info:
                        ct_name, ct_param = chunk_tool_info
                        resolved = mcp_client.resolve_chunks(
                            chunk_ids,
                            token=task.auth_token,
                            chunk_tool_name=ct_name,
                            chunk_param_name=ct_param,
                        )
                        if resolved:
                            chunk_text = mcp_client.format_resolved_chunks(resolved)
                            if isinstance(output, list):
                                output.append({'type': 'text', 'text': chunk_text})
                            else:
                                output = str(output) + chunk_text

                _seen_tool_calls[ck] = output
                if conv_tool_info:
                    inner = mcp_client.strip_mcp_prefix(blk.name)
                    if inner == conv_tool_info[0]:
                        tset = _tokenize_query(blk.input)
                        if tset:
                            _seen_queries[frozenset(tset)] = output
                            # Also update attempt-level cache (thread-safe)
                            if attempt_rag_query_cache is not None:
                                _frozen_tset = frozenset(tset)
                                if attempt_rag_query_lock is not None:
                                    with attempt_rag_query_lock:
                                        attempt_rag_query_cache[_frozen_tset] = output
                                else:
                                    attempt_rag_query_cache[_frozen_tset] = output
                last_tool_output = output
                output_str = str(output)

                result_content = _summarize_large_output(output_str, _TOOL_RESULT_LIMIT)
                if len(output_str) > _TOOL_RESULT_LIMIT:
                    result_content = (
                        f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                        f'showing first {_TOOL_RESULT_LIMIT:,}]\n' + result_content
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
                            output_str, _REASONING_SUMMARY_LIMIT
                        ),
                    }
                )
                # Auto-extract evidence from MCP result (Item 1, Hook 2)
                step_ledger_entries.extend(
                    _auto_extract_evidence(
                        blk.name,
                        blk.input,
                        output,
                        step.step_number,
                        f'{blk.name}:step{step.step_number}',
                    )
                )

            _pending_mcp.clear()

        if not has_tool_use:
            break

        tool_round += 1

        # Feed tool results back
        messages.append({'role': 'assistant', 'content': response.content})
        messages.append({'role': 'user', 'content': tool_results})

        # --- Structured reasoning only when it adds value ---
        # Skip the extra LLM call on normal rounds; only reason when there
        # was a tool error or after multiple tool rounds (3+) to catch loops.
        if round_had_error or tool_round >= _REASONING_TRIGGER_ROUND:
            reasoning = _reason_after_tool_round(
                step=step,
                tool_calls_summary=tool_calls_summary,
                skill=skill,
                tracer=tracer,
                parent_span=step_span,
                task=task,
                call_budget=call_budget,
                step_ledger_entries=step_ledger_entries,
            )
            reasoning_steps.append(reasoning)
            # Auto-extract from reasoning text (Item 1, Hook 3)
            step_ledger_entries.extend(
                _auto_extract_from_reasoning(reasoning.reasoning, step.step_number)
            )

            if reasoning.assessment in ('insufficient', 'unexpected'):
                if _step_produced_artifact(tool_calls_summary):
                    logger.info(
                        'Step %d: reasoning said %s but step produced artifacts — '
                        'overriding to sufficient',
                        step.step_number,
                        reasoning.assessment,
                    )
                    reasoning = ToolReasoningStep(
                        step=reasoning.step,
                        assessment='sufficient',
                        reasoning=(
                            f'Original assessment was {reasoning.assessment}, but the '
                            f'step produced tangible artifacts. Proceeding without re-plan.'
                        ),
                        plan_revision=None,
                    )
                else:
                    # Scoped retry: if the failure is a hard tool failure
                    # (exit_code != 0), inject a retry hint and let the LLM
                    # fix the script within the same step rather than breaking
                    # out for a full plan revision.
                    hard_failures = _detect_hard_tool_failures(tool_calls_summary)
                    if hard_failures and tool_round < max_rounds - 1:
                        logger.info(
                            'Step %d: reasoning said %s due to hard failure — '
                            'injecting retry guidance instead of breaking',
                            step.step_number,
                            reasoning.assessment,
                        )
                        messages.append(
                            {
                                'role': 'user',
                                'content': (
                                    'The previous tool call failed with a non-zero exit code: '
                                    f'{"; ".join(hard_failures)}. '
                                    'Fix the issue and retry the tool call. Common fixes: '
                                    'add missing imports, check file paths exist, handle '
                                    'missing data or columns, verify sheet/column names. '
                                    'Do NOT give up — fix the script and run it again.'
                                ),
                            }
                        )
                        continue  # retry within the step

                    # RAG-to-programmatic bridging: if extraction failed and
                    # prior tool results contain markdown tables with numeric
                    # data, use them as a secondary source.
                    if (
                        step.expected_output
                        and step.expected_output.get('type') == 'numeric_data'
                        and tool_round >= _MIN_TOOL_ROUNDS_FOR_RAG_BRIDGE
                    ):
                        rag_text = ''
                        for prior_tc in tool_calls_summary:
                            result_text = str(prior_tc.get('result', ''))
                            if '|' in result_text:
                                rag_text += result_text + '\n'

                        if rag_text:
                            tables = _extract_tables_from_rag(rag_text)
                            if tables and _tables_contain_numeric_data(tables):
                                logger.info(
                                    'Step %d: RAG chunks contain tabular data — '
                                    'injecting as secondary source',
                                    step.step_number,
                                )
                                rag_entries = _tables_to_evidence_entries(
                                    tables, step.step_number, source='rag_fallback'
                                )
                                step_ledger_entries.extend(rag_entries)

                                messages.append(
                                    {
                                        'role': 'user',
                                        'content': (
                                            'FALLBACK: Programmatic Excel extraction has '
                                            'failed multiple times. However, RAG chunks '
                                            'from prior tool calls contain markdown tables '
                                            'with numeric data from the same source. This '
                                            'data has been recorded in the evidence ledger '
                                            'with confidence="low". You may use it as a '
                                            'secondary source while noting in '
                                            'attorney_review_notes that the data was '
                                            'extracted from RAG chunks rather than the '
                                            'original file. Continue with this data.'
                                        ),
                                    }
                                )
                                continue  # retry with RAG data available

                    logger.info(
                        'Step %d tool reasoning: %s — breaking for plan revision',
                        step.step_number,
                        reasoning.assessment,
                    )
                    break

        # Per-step LLM call limit
        if (
            _max_llm_this_step is not None
            and _llm_calls_this_step >= _max_llm_this_step
        ):
            logger.info(
                'Step %d: per-step LLM limit reached (%d/%d)',
                step.step_number,
                _llm_calls_this_step,
                _max_llm_this_step,
            )
            break

    # --- Result extraction: prefer actual tool output over LLM narrative ---
    # The LLM's text block is often a narrative description ("I found X and
    # did Y") rather than the substantive content.  When the skill expects
    # structured JSON, prefer the last tool result if it contains valid JSON.
    if final_output is None and last_tool_output is not None:
        final_output = str(last_tool_output)
    elif is_final_step and last_tool_output is not None:
        final_text = str(final_output) if final_output else ''
        if not _is_valid_json(final_text):
            tool_str = str(last_tool_output)
            if _is_valid_json(tool_str):
                final_output = tool_str

    # Parse JSON strings into dicts so downstream validation works correctly
    if isinstance(final_output, str) and _is_valid_json(final_output):
        import contextlib

        with contextlib.suppress(ValueError, TypeError):
            final_output = _json_mod.loads(_strip_json_fences(final_output))

    return StepResult(
        step_number=step.step_number,
        success=True,
        output=final_output,
        skipped_mcp=_mcp_skipped,
        reasoning_steps=reasoning_steps,
        ledger_entries=step_ledger_entries,
        ledger_gaps=step_ledger_gaps,
    )


# Re-reasoning after each step

_REASSESS_TOOL: dict = {
    'name': 'step_assessment',
    'description': (
        'Assess the result of the step you just completed and decide '
        'whether the remaining plan should be revised.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['assessment', 'reasoning', 'next_step'],
        'properties': {
            'assessment': {
                'type': 'string',
                'enum': ['sufficient', 'insufficient', 'unexpected'],
                'description': (
                    'sufficient — result is good, continue with the plan; '
                    'insufficient — need additional information before proceeding; '
                    'unexpected — result is surprising and the plan should change'
                ),
            },
            'reasoning': {
                'type': 'string',
                'description': 'Explain why you reached this assessment',
            },
            'revised_steps': {
                'type': ['array', 'null'],
                'items': {
                    'type': 'object',
                    'required': ['step_number', 'description'],
                    'properties': {
                        'step_number': {'type': 'integer'},
                        'description': {'type': 'string'},
                        'tool': {'type': 'string'},
                        'inputs': {'type': 'object'},
                        'depends_on': {
                            'type': 'array',
                            'items': {'type': 'integer'},
                            'description': 'Step numbers this revised step depends on.',
                        },
                    },
                },
                'description': (
                    'If the remaining plan needs to change, provide the full '
                    'replacement list of remaining steps (re-numbered starting '
                    'from the next step number). null if no change is needed.'
                ),
            },
            'next_step': {
                'type': 'string',
                'description': 'Brief description of what should happen next',
            },
        },
    },
}


def _reassess_step(
    completed_step: PlanStep,
    step_output: str | None,
    remaining_steps: list[PlanStep],
    skill: SkillConfig,
    tracer: AgentTracer,
    parent_span: Any,
    task: TaskRequest | None = None,
    call_budget: CallBudget | None = None,
) -> StepAssessment:
    """Call the LLM to re-reason about the plan after a step completes."""

    remaining_text = (
        '\n'.join(f'  {s.step_number}. {s.description}' for s in remaining_steps)
        or '  (none — this was the last step)'
    )

    user_content = (
        f'You just completed: {completed_step.description}\n'
        f'Result: {step_output or "(no output)"}\n\n'
        f'Your current remaining plan is:\n{remaining_text}\n\n'
        'Given what you just learned:\n'
        '1. Is this result sufficient to continue, or do you need additional information?\n'
        '2. Are your remaining steps still valid, or do they need to be revised?\n'
        '3. What is your updated plan?\n\n'
        'Use the step_assessment tool to respond.'
    )

    messages: list[dict[str, Any]] = [{'role': 'user', 'content': user_content}]

    complexity = task.complexity if task else 'low'
    model = skill.resolve_model('execute', complexity)

    response = _client.messages.create(
        model=model,
        max_tokens=1024,
        system=skill.instructions,
        tools=[_REASSESS_TOOL],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name=f'reassess-after-step-{completed_step.step_number}',
        parent=parent_span,
    )

    # Parse the structured response
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'step_assessment':
            data = block.input
            revised = None
            if data.get('revised_steps'):
                revised = [PlanStep(**s) for s in data['revised_steps']]
            return StepAssessment(
                assessment=data.get('assessment', 'sufficient'),
                reasoning=data.get('reasoning', ''),
                revised_steps=revised,
                next_step=data.get('next_step', ''),
            )

    # Fallback: if the model didn't use the tool, assume sufficient
    return StepAssessment(
        assessment='sufficient',
        reasoning='Model did not produce a structured assessment; defaulting to sufficient.',
        next_step='continue',
    )


# Output synthesis guard


def _strip_json_fences(text: str) -> str:
    """Strip markdown code fences (```json ... ```) if present."""
    cleaned = text.strip()
    cleaned = re.sub(r'^```(?:json)?\s*\n?', '', cleaned)
    cleaned = re.sub(r'\n?```\s*$', '', cleaned)
    return cleaned.strip()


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


def _ensure_json_output(  # noqa: PLR0912
    output: Any,
    skill: SkillConfig,
    results: list[StepResult],
    step_summaries: list[str],
    tracer: AgentTracer,
    task: TaskRequest | None = None,
    call_budget: CallBudget | None = None,
    full_step_outputs: list[str] | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    evidence_ledger: EvidenceLedger | None = None,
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
    output_str = str(output)
    if _is_valid_json(output_str):
        return output, False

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

    # Build CRITICAL RESULTS block from high-confidence calculation_trail ledger entries.
    # These are injected at the very top of the prompt — deterministic template
    # construction from the existing data store, no extraction logic needed.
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

    complexity = task.complexity if task else 'low'
    model = skill.resolve_model('execute', complexity)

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
# Resolved-context preamble for step prompts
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
    """Build an 'ESTABLISHED CONTEXT' preamble for step prompts.

    Pulls high-confidence evidence entries from the ledger and the list of
    already-downloaded files from the manifest, then formats them as concrete
    resolved facts.  Injecting this at the top of each step prompt makes it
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
        'The information below was produced by prior steps in this task.\n'
        'Do NOT call any tool to re-read, re-download, re-parse, or re-extract '
        'these values.  Use them directly.\n\n' + '\n\n'.join(parts)
    )


# Dependency-scoped injection helpers


def _get_dependency_chain(
    step: PlanStep,
    all_steps: dict[int, PlanStep],
) -> set[int]:
    """Return the transitive set of step numbers in *step*'s depends_on chain."""
    visited: set[int] = set()
    queue = list(step.depends_on)
    while queue:
        dep = queue.pop(0)
        if dep in visited:
            continue
        visited.add(dep)
        dep_step = all_steps.get(dep)
        if dep_step is not None:
            queue.extend(dep_step.depends_on)
    return visited


def _get_scoped_summaries(
    step: PlanStep,
    all_steps: dict[int, PlanStep],
    summaries_by_step: dict[int, str],
) -> list[str] | None:
    """Return summaries only for steps in the dependency chain.

    Falls back to all prior summaries when the step has no depends_on
    (backward compatibility with plans that don't use dependencies).
    """
    if not step.depends_on:
        # No dependencies declared — fall back to all summaries for compatibility
        all_summaries = [summaries_by_step[sn] for sn in sorted(summaries_by_step)]
        return all_summaries if all_summaries else None

    chain = _get_dependency_chain(step, all_steps)
    scoped = [summaries_by_step[sn] for sn in sorted(chain) if sn in summaries_by_step]
    return scoped if scoped else None


def _summarize_step_for_carry_forward(
    result: StepResult,
    step: PlanStep,
) -> str:
    """Produce the canonical summary for injection into subsequent steps.

    Uses tool_reasoning summaries when available (they capture what was
    *learned*, not raw output).  Falls back to truncated output.
    """
    if result.reasoning_steps:
        last = result.reasoning_steps[-1]
        return f'Step {step.step_number} ({step.description}): {last.reasoning}'
    output_preview = str(result.output or '')
    if len(output_preview) > _STEP_SUMMARY_TRUNCATE_LEN:
        output_preview = output_preview[:_STEP_SUMMARY_TRUNCATE_LEN] + '... [truncated]'
    return (
        f'Step {step.step_number} ({step.description}): '
        f'{"OK" if result.success else "FAILED"}\n'
        f'Output: {output_preview}'
    )


# ---------------------------------------------------------------------------
# DAG parallel execution helpers
# ---------------------------------------------------------------------------


def _execute_one_step(
    step: PlanStep,
    *,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    context_documents: list[dict] | None,
    mcp_tools: list[dict] | None,
    chunk_tool_info: tuple[str, str] | None,
    conv_tool_info: tuple[str, str, str] | None,
    sub_agent_counter: dict,
    _sub_agent_lock: threading.Lock,
    attempt_conv_counter: dict,
    _attempt_conv_lock: threading.Lock,
    call_budget: CallBudget | None,
    evidence_ledger: EvidenceLedger | None,
    all_steps: dict[int, PlanStep],
    summaries_by_step: dict[int, str],
    is_final_step: bool,
    download_manifest: Any | None = None,
    python_call_cache: dict | None = None,
    python_opened_paths: set | None = None,
    non_critical_conv_counter: dict | None = None,
    download_call_cache: dict | None = None,
    attempt_rag_query_cache: dict | None = None,
    attempt_rag_query_lock: threading.Lock | None = None,
) -> StepResult:
    """Execute a single step with retry gate.  Thread-safe for DAG parallel use.

    Returns the StepResult (without reassessment — that is done by the caller
    because reassessment needs knowledge of remaining steps which only the
    DAG scheduler knows).
    """
    # Compute scoped summaries for this step
    scoped_summaries = _get_scoped_summaries(step, all_steps, summaries_by_step)

    # Thread-safe copies of counters for the step (the counters are dicts with
    # a single 'count' key; reads/writes are guarded by locks).
    with tracer.span(f'step-{step.step_number}') as step_span:
        result = _run_step(
            step,
            task,
            skill,
            tracer,
            step_span,
            context_documents,
            mcp_tools,
            chunk_tool_info=chunk_tool_info,
            conv_tool_info=conv_tool_info,
            sub_agent_counter=sub_agent_counter,
            prior_step_summaries=scoped_summaries,
            is_final_step=is_final_step,
            call_budget=call_budget,
            attempt_conv_counter=attempt_conv_counter,
            evidence_ledger=evidence_ledger,
            download_manifest=download_manifest,
            python_call_cache=python_call_cache,
            python_opened_paths=python_opened_paths,
            non_critical_conv_counter=non_critical_conv_counter,
            download_call_cache=download_call_cache,
            attempt_rag_query_cache=attempt_rag_query_cache,
            attempt_rag_query_lock=attempt_rag_query_lock,
        )

        # Retry-before-replan gate for transient retrieval failures
        retrieval_retry_count = 0
        while retrieval_retry_count < _MAX_RETRIEVAL_RETRIES and _is_retrieval_failure(
            result
        ):
            retrieval_retry_count += 1
            logger.info(
                'Step %d: transient retrieval failure — retrying (%d/%d)',
                step.step_number,
                retrieval_retry_count,
                _MAX_RETRIEVAL_RETRIES,
            )
            result = _run_step(
                step,
                task,
                skill,
                tracer,
                step_span,
                context_documents,
                mcp_tools,
                chunk_tool_info=chunk_tool_info,
                conv_tool_info=conv_tool_info,
                sub_agent_counter=sub_agent_counter,
                prior_step_summaries=scoped_summaries,
                is_final_step=is_final_step,
                call_budget=call_budget,
                attempt_conv_counter=attempt_conv_counter,
                evidence_ledger=evidence_ledger,
                download_manifest=download_manifest,
                python_call_cache=python_call_cache,
                python_opened_paths=python_opened_paths,
                non_critical_conv_counter=non_critical_conv_counter,
                download_call_cache=download_call_cache,
                attempt_rag_query_cache=attempt_rag_query_cache,
                attempt_rag_query_lock=attempt_rag_query_lock,
            )

    return result


def _run_steps_parallel(
    steps: list[PlanStep],
    *,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    context_documents: list[dict] | None,
    mcp_tools: list[dict] | None,
    chunk_tool_info: tuple[str, str] | None,
    conv_tool_info: tuple[str, str, str] | None,
    sub_agent_counter: dict,
    sub_agent_lock: threading.Lock,
    attempt_conv_lock: threading.Lock,
    call_budget: CallBudget | None,
    evidence_ledger: EvidenceLedger | None,
    all_steps: dict[int, PlanStep],
    summaries_by_step: dict[int, str],
    download_manifest: Any | None = None,
    python_call_cache: dict | None = None,
    python_opened_paths: set | None = None,
    non_critical_conv_counter: dict | None = None,
    download_call_cache: dict | None = None,
    attempt_rag_query_cache: dict | None = None,
    attempt_rag_query_lock: threading.Lock | None = None,
) -> list[tuple[PlanStep, StepResult]]:
    """Execute multiple independent steps concurrently via a thread pool.

    Each step gets its own evidence ledger partition (if available) that is
    merged back after all steps complete.
    """
    results: list[tuple[PlanStep, StepResult]] = [None] * len(steps)  # type: ignore[list-item]

    # Partition the evidence ledger per-step (if available)
    step_ledgers: dict[int, EvidenceLedger] = {}
    if evidence_ledger is not None:
        for step in steps:
            # Each parallel step gets a fresh empty ledger for isolation;
            # they read from the shared ledger state but write to their own.
            step_ledgers[step.step_number] = EvidenceLedger()

    def _worker(idx: int, step: PlanStep) -> tuple[int, PlanStep, StepResult]:
        local_ledger = step_ledgers.get(step.step_number, evidence_ledger)
        # Give each parallel step its own conversation counter so steps don't
        # compete for the global RAG budget.  The per-step hard limit
        # (_MAX_CONV_TOOL_CALLS_PER_STEP) still applies within each step.
        # The shared attempt_conv_counter is intentionally NOT used here —
        # parallel steps have independent budgets to avoid the scenario where
        # step A exhausts the shared pool before step B has had a chance to run.
        local_conv_counter: dict = {'count': 0}
        res = _execute_one_step(
            step,
            task=task,
            skill=skill,
            tracer=tracer,
            context_documents=context_documents,
            mcp_tools=mcp_tools,
            chunk_tool_info=chunk_tool_info,
            conv_tool_info=conv_tool_info,
            sub_agent_counter=sub_agent_counter,
            _sub_agent_lock=sub_agent_lock,
            attempt_conv_counter=local_conv_counter,
            _attempt_conv_lock=attempt_conv_lock,
            call_budget=call_budget,
            evidence_ledger=local_ledger,
            all_steps=all_steps,
            summaries_by_step=summaries_by_step,
            is_final_step=False,  # parallel steps are never final
            download_manifest=download_manifest,
            python_call_cache=python_call_cache,
            python_opened_paths=python_opened_paths,
            non_critical_conv_counter=non_critical_conv_counter,
            download_call_cache=download_call_cache,
            attempt_rag_query_cache=attempt_rag_query_cache,
            attempt_rag_query_lock=attempt_rag_query_lock,
        )
        return idx, step, res

    with ThreadPoolExecutor(max_workers=min(len(steps), 4)) as pool:
        futures = {pool.submit(_worker, i, s): i for i, s in enumerate(steps)}
        for future in as_completed(futures):
            idx, step, result = future.result()
            results[idx] = (step, result)

    # Merge partitioned ledgers back into the shared ledger
    if evidence_ledger is not None:
        for step in steps:
            part = step_ledgers.get(step.step_number)
            if part is not None:
                # Merge entries and gaps from the partition
                for entry in part.entries:
                    evidence_ledger.add_entry(entry)
                for gap in part.gaps:
                    evidence_ledger.add_gap(gap)

    return results


# Public API


def execute(  # noqa: PLR0912, PLR0915
    plan: AgentPlan,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    context_documents: list[dict] | None = None,
    mcp_tools: list[dict] | None = None,
    chunk_tool_info: tuple[str, str] | None = None,
    conv_tool_info: tuple[str, str, str] | None = None,
    call_budget: CallBudget | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    download_manifest: Any | None = None,
) -> tuple[list[StepResult], Any, bool]:
    """
    Execute plan steps using a DAG scheduler for parallel-capable plans.

    When the dependency graph is a simple linear chain, falls back to
    sequential execution (same as before).  When independent steps exist
    (based on ``depends_on`` relationships), dispatches them concurrently
    via a thread pool.

    Step reassessment is conditional (item 6): it only fires when a step
    had an error, produced empty output, or tool reasoning flagged an
    issue.  Clean successful steps skip the reassessment LLM call.

    Parameters
    ----------
    context_documents:
        Pre-fetched document content from the context-resolution phase.
    mcp_tools:
        Pre-fetched MCP tool catalog (from tools/list).
    chunk_tool_info:
        Chunk retrieval tool (name, id_param) tuple detected via schema inspection.
    call_budget:
        Tracks total LLM calls across the task.
    evidence_ledger:
        Structured evidence accumulator — entries/gaps are merged in after
        each step completes and passed to each step so it knows what has
        already been found.

    Returns (step_results, final_output, budget_exceeded).
    """
    budget: ExecutionBudget = skill.execution_budget
    results: list[StepResult] = []
    last_output: Any = None
    steps_executed = 0
    replanning_cycles = 0
    budget_exceeded = False
    sub_agent_counter: dict = {'count': 0}

    # Reserve RAG budget for critical-path steps (mcp_required=True).
    # Each critical step gets up to _MAX_CONV_TOOL_CALLS_PER_STEP calls reserved
    # from the attempt budget. Non-critical steps share the remaining pool,
    # preventing them from starving critical-path steps of RAG capacity.
    _critical_step_count = sum(
        1 for s in plan.steps if getattr(s, 'mcp_required', False)
    )
    _critical_reserved = min(
        _critical_step_count * _MAX_CONV_TOOL_CALLS_PER_STEP,
        _MAX_CONV_CALLS_PER_ATTEMPT - 3,  # always leave ≥3 for non-critical
    )
    _non_critical_soft_limit = _MAX_CONV_CALLS_PER_ATTEMPT - _critical_reserved
    logger.info(
        'Task %s | RAG budget: total=%d, critical_reserved=%d (%d steps x %d), '
        'non_critical_soft_limit=%d',
        task.task_id,
        _MAX_CONV_CALLS_PER_ATTEMPT,
        _critical_reserved,
        _critical_step_count,
        _MAX_CONV_TOOL_CALLS_PER_STEP,
        _non_critical_soft_limit,
    )
    attempt_conv_counter: dict = {
        'count': 0,
        'non_critical_limit': _non_critical_soft_limit,
    }

    python_call_cache: dict[str, Any] = {}  # SHA-256(code) → result; attempt-scoped
    download_call_cache: dict[str, Any] = {}  # call_key → result; attempt-scoped
    python_opened_paths: set[
        str
    ] = set()  # paths opened by python3; powers ALREADY PARSED tag
    non_critical_conv_counter: dict = {
        'count': 0
    }  # RAG calls from mcp_required=False steps
    # Keyed by step_number for dependency-scoped injection
    summaries_by_step: dict[int, str] = {}
    full_step_outputs: list[str] = []  # item 12a: preserve full outputs for synthesis
    synthesis_failed = False

    # Build step lookup for dependency chain resolution
    all_steps: dict[int, PlanStep] = {s.step_number: s for s in plan.steps}

    # Attempt-scoped RAG query dedup cache (cross-step + cross-parallel-step).
    # Keyed by frozenset of query tokens; values are the full tool result.
    # Thread-safe via attempt_rag_query_lock.
    attempt_rag_query_cache: dict = {}
    # Thread-safety locks for shared mutable state during parallel execution
    sub_agent_lock = threading.Lock()
    attempt_conv_lock = threading.Lock()
    attempt_rag_query_lock = threading.Lock()

    # DAG scheduler
    dag = StepDAG(plan.steps)
    use_dag = not dag.is_linear()
    if use_dag:
        logger.info(
            'Plan has parallel-capable DAG — using concurrent step execution '
            '(%d steps, %d independent roots)',
            len(plan.steps),
            len(dag.ready_steps()),
        )

    try:
        while not dag.all_done():
            # --- Budget: max steps guard ---
            if steps_executed >= budget.max_steps:
                logger.warning(
                    'Budget exceeded: executed %d/%d steps — returning partial result',
                    steps_executed,
                    budget.max_steps,
                )
                budget_exceeded = True
                break

            ready = dag.ready_steps()
            if not ready:
                logger.error(
                    'DAG deadlock: no ready steps but %d remain', dag.remaining_count()
                )
                budget_exceeded = True
                break

            # ---- Parallel path: multiple independent steps ready ----
            if use_dag and len(ready) > 1:
                logger.info(
                    'DAG: dispatching %d steps in parallel: %s',
                    len(ready),
                    [s.step_number for s in ready],
                )
                parallel_results = _run_steps_parallel(
                    ready,
                    task=task,
                    skill=skill,
                    tracer=tracer,
                    context_documents=context_documents,
                    mcp_tools=mcp_tools,
                    chunk_tool_info=chunk_tool_info,
                    conv_tool_info=conv_tool_info,
                    sub_agent_counter=sub_agent_counter,
                    sub_agent_lock=sub_agent_lock,
                    attempt_conv_lock=attempt_conv_lock,
                    call_budget=call_budget,
                    evidence_ledger=evidence_ledger,
                    all_steps=all_steps,
                    summaries_by_step=summaries_by_step,
                    download_manifest=download_manifest,
                    python_call_cache=python_call_cache,
                    python_opened_paths=python_opened_paths,
                    non_critical_conv_counter=non_critical_conv_counter,
                    download_call_cache=download_call_cache,
                    attempt_rag_query_cache=attempt_rag_query_cache,
                    attempt_rag_query_lock=attempt_rag_query_lock,
                )

                # Process each parallel result (no reassessment for parallel
                # steps — reassessment requires knowing "remaining steps"
                # which is ambiguous when multiple steps complete at once)
                for step, result in parallel_results:
                    result.assessment = StepAssessment(
                        assessment='sufficient',
                        reasoning='Parallel step — reassessment deferred.',
                        next_step='continue',
                    )

                    dag.mark_completed(step.step_number, result)
                    results.append(result)
                    steps_executed += 1

                    output_preview = str(result.output or '')
                    full_step_outputs.append(
                        f'Step {step.step_number} ({step.description}): '
                        f'{"OK" if result.success else "FAILED"}\n'
                        f'Output: {output_preview}'
                    )
                    summaries_by_step[
                        step.step_number
                    ] = _summarize_step_for_carry_forward(result, step)
                    all_steps[step.step_number] = step

                    if result.success:
                        last_output = result.output
                    else:
                        logger.warning(
                            'Step %d failed: %s', step.step_number, result.error
                        )

                if budget_exceeded:
                    break
                continue

            # ---- Sequential path: single ready step ----
            step = ready[0]
            is_final_step = dag.remaining_count() == 1

            result = _execute_one_step(
                step,
                task=task,
                skill=skill,
                tracer=tracer,
                context_documents=context_documents,
                mcp_tools=mcp_tools,
                chunk_tool_info=chunk_tool_info,
                conv_tool_info=conv_tool_info,
                sub_agent_counter=sub_agent_counter,
                _sub_agent_lock=sub_agent_lock,
                attempt_conv_counter=attempt_conv_counter,
                _attempt_conv_lock=attempt_conv_lock,
                call_budget=call_budget,
                evidence_ledger=evidence_ledger,
                all_steps=all_steps,
                summaries_by_step=summaries_by_step,
                is_final_step=is_final_step,
                download_manifest=download_manifest,
                python_call_cache=python_call_cache,
                python_opened_paths=python_opened_paths,
                non_critical_conv_counter=non_critical_conv_counter,
                download_call_cache=download_call_cache,
                attempt_rag_query_cache=attempt_rag_query_cache,
                attempt_rag_query_lock=attempt_rag_query_lock,
            )

            # --- Merge step evidence into the shared ledger ---
            if evidence_ledger is not None:
                for entry in result.ledger_entries:
                    evidence_ledger.add_entry(entry)
                for gap in result.ledger_gaps:
                    evidence_ledger.add_gap(gap)

            # --- Check tool-level reasoning for early plan revision ---
            tool_reasoning_triggered_replan = False
            tool_reasoning_result = None
            if result.reasoning_steps:
                last_reasoning = result.reasoning_steps[-1]
                tool_reasoning_result = last_reasoning.assessment
                if last_reasoning.assessment in ('insufficient', 'unexpected'):
                    if replanning_cycles >= budget.max_replanning_cycles:
                        logger.warning(
                            'Tool reasoning flagged %s but replanning budget exhausted '
                            '(%d/%d) — setting requires_human_review',
                            last_reasoning.assessment,
                            replanning_cycles,
                            budget.max_replanning_cycles,
                        )
                        budget_exceeded = True
                    else:
                        tool_reasoning_triggered_replan = True

            # --- Conditional step reassessment (item 6) ---
            remaining_pending = [
                dag.steps[sn]
                for sn in dag.steps
                if sn not in dag.completed and sn != step.step_number
            ]
            should_reassess = (
                tool_reasoning_triggered_replan
                or not result.success
                or result.output is None
                or (isinstance(result.output, str) and result.output.strip() == '')
                or tool_reasoning_result in ('unexpected', 'insufficient')
            )

            if should_reassess and (
                remaining_pending or tool_reasoning_triggered_replan
            ):
                assessment = _reassess_step(
                    completed_step=step,
                    step_output=result.output,
                    remaining_steps=remaining_pending,
                    skill=skill,
                    tracer=tracer,
                    parent_span=parent_span,
                    task=task,
                    call_budget=call_budget,
                )
                result.assessment = assessment
            else:
                assessment = StepAssessment(
                    assessment='sufficient',
                    reasoning='Step completed successfully — no reassessment needed.',
                    next_step='continue' if remaining_pending else 'done',
                )
                result.assessment = assessment

            dag.mark_completed(step.step_number, result)
            results.append(result)
            steps_executed += 1

            # Store full output for synthesis (item 12a)
            output_preview = str(result.output or '')
            full_step_outputs.append(
                f'Step {step.step_number} ({step.description}): '
                f'{"OK" if result.success else "FAILED"}\n'
                f'Output: {output_preview}'
            )

            # Build canonical carry-forward summary
            summaries_by_step[step.step_number] = _summarize_step_for_carry_forward(
                result, step
            )
            all_steps[step.step_number] = step

            if result.success:
                last_output = result.output
            else:
                logger.warning('Step %d failed: %s', step.step_number, result.error)

            if budget_exceeded:
                break

            # --- Handle plan revision (from step assessment or tool reasoning) ---
            if assessment.revised_steps is not None or tool_reasoning_triggered_replan:
                if replanning_cycles >= budget.max_replanning_cycles:
                    logger.warning(
                        'Replanning budget exhausted (%d/%d cycles) — '
                        'continuing with original remaining steps',
                        replanning_cycles,
                        budget.max_replanning_cycles,
                    )
                else:
                    replanning_cycles += 1
                    attempt_conv_counter['count'] = 0
                    non_critical_conv_counter['count'] = 0
                    if assessment.revised_steps is not None:
                        logger.info(
                            'Step %d triggered re-plan (cycle %d/%d): assessment=%s — '
                            'replacing %d remaining steps with %d revised steps '
                            '(conversation counter reset)',
                            step.step_number,
                            replanning_cycles,
                            budget.max_replanning_cycles,
                            assessment.assessment,
                            dag.remaining_count(),
                            len(assessment.revised_steps),
                        )
                        # Remove pending steps from DAG and add revised ones
                        dag.remove_pending()
                        dag.add_steps(assessment.revised_steps)
                        for s in assessment.revised_steps:
                            all_steps[s.step_number] = s
                    else:
                        logger.info(
                            'Step %d tool reasoning triggered re-plan (cycle %d/%d) '
                            '(conversation counter reset)',
                            step.step_number,
                            replanning_cycles,
                            budget.max_replanning_cycles,
                        )

        # --- Output synthesis guard ---
        # If the skill expects JSON output but execution produced non-JSON text,
        # make one final LLM call to synthesize structured output from the step
        # results.  Uses full (non-truncated) step outputs when available (item 12a).
        # Also attempt synthesis when last_output is None but steps produced data,
        # so we don't propagate None to the validator.
        if skill.output_schema and (last_output is not None or results):
            # Build flat summary list for synthesis from the keyed dict
            flat_summaries = [summaries_by_step[sn] for sn in sorted(summaries_by_step)]
            last_output, synthesis_failed = _ensure_json_output(
                last_output,
                skill,
                results,
                flat_summaries,
                tracer,
                task=task,
                call_budget=call_budget,
                full_step_outputs=full_step_outputs,
                parent_span=parent_span,
                prior_attempt_output=prior_attempt_output,
                evidence_ledger=evidence_ledger,
            )

    except BudgetExhaustedError:
        logger.warning(
            'LLM call budget exhausted during execution — returning %d partial step results',
            len(results),
        )
        budget_exceeded = True

    return results, last_output, budget_exceeded or synthesis_failed
