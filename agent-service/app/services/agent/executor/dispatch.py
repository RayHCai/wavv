"""Tool dispatch registry and schema construction.

Extracted from the monolithic executor.py — provides:

- ``dispatch_tool()``            — route a tool call to its implementation
- ``dispatch_mcp_batch_sync()``  — parallel MCP dispatch
- ``is_empty_tool_output()``     — detect empty/error tool outputs
- ``summarize_large_output()``   — intelligently truncate large output
- ``materialize_tool_result()``  — persist large results to workspace files
- ``get_tool_cost_tier()``       — cost tier lookup for a tool name
- ``build_tool_schemas()``       — build Anthropic tool schemas for allowed tools
"""

from __future__ import annotations

import hashlib as _hashlib
import json as _json_mod
import logging
import re
from pathlib import Path as _Path
from typing import Any

from app.core.constants import ToolName
from app.schemas.types import CallBudget, TaskRequest
from app.services.agent.llm_utils import (
    extract_text,
    has_budget,
    traced_llm_call,
)
from app.services.agent.tools import bash, download, file_tools, mcp_client, python_tool
from app.services.agent.tools.docling_utils import (
    extract_docling_text,
    is_docling_json,
    try_extract_text_from_json_string,
)

from .constants import (
    _EVIDENCE_TOOL_SCHEMA,
    _HUMAN_INPUT_TOOL_SCHEMA,
    _INSPECT_RETRIEVALS_TOOL_SCHEMA,
    _LOOKUP_SKILL_TOOL_SCHEMA,
    _MATERIALIZATION_MODEL,
    _MATERIALIZATION_SUBDIR,
    _MCP_CHEAP_PATTERNS,
    _MCP_EXPENSIVE_PATTERNS,
    _SCRATCH_PAD_TOOL_SCHEMA,
    _SEARCH_HISTORY_TOOL_SCHEMA,
    _SUBMIT_OUTPUT_TOOL_SCHEMA,
    _SUMMARY_SINGLE_PASS_LIMIT,
    _TOOL_COST_TIERS,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Dispatch helpers (thin wrappers for registry entries)
# ---------------------------------------------------------------------------


def _dispatch_python(
    inputs: dict, *, _dispatch_ctx: dict | None = None, **_kw: Any
) -> Any:
    """Extract the code argument from various key names and run Python."""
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
    workdir = inputs.get('workdir') or (_dispatch_ctx or {}).get('workspace_dir')
    return python_tool.run_python(code=code, workdir=workdir)


# --- Lazy-loaded dispatchers (avoid importing heavy modules at top level) ---


def _dispatch_excel_inspect(inputs: dict, **_kw: Any) -> Any:
    from app.services.agent.tools.excel_structure import inspect_workbook

    try:
        return inspect_workbook(**inputs)
    except (FileNotFoundError, KeyError, ValueError) as exc:
        return {'error': str(exc)}


def _dispatch_excel_read_range(inputs: dict, **_kw: Any) -> Any:
    from app.services.agent.tools.excel_structure import cell_range

    try:
        return cell_range(**inputs)
    except (FileNotFoundError, KeyError, ValueError) as exc:
        return {'error': str(exc)}


def _dispatch_http_call(inputs: dict, **_kw: Any) -> Any:
    from app.services.agent.tools.http_tool import http_call as _http_call

    return _http_call(**inputs)


def _dispatch_web_search(
    inputs: dict, *, _dispatch_ctx: dict | None = None, **_kw: Any
) -> Any:
    from app.services.agent.tools.web_search import web_search as _web_search

    breaker = (_dispatch_ctx or {}).get('web_search_breaker')
    return _web_search(**inputs, breaker=breaker)


def _dispatch_web_fetch(inputs: dict, **_kw: Any) -> Any:
    from app.services.agent.tools.web_fetch import web_fetch as _web_fetch

    return _web_fetch(**inputs)


def _dispatch_site_traverse(inputs: dict, **_kw: Any) -> Any:
    from app.services.agent.tools.site_traversal import (
        site_traverse as _site_traverse,
    )

    return _site_traverse(**inputs)


def _dispatch_spawn_sub_agent(
    inputs: dict,
    *,
    task: TaskRequest,
    _dispatch_ctx: dict[str, Any] | None = None,
    **_kw: Any,
) -> Any:
    from app.services.agent.sub_agent import spawn_sub_agent

    _dispatch_ctx = _dispatch_ctx or {}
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


def _dispatch_upload_document(
    inputs: dict,
    *,
    task: Any = None,
    _dispatch_ctx: dict[str, Any] | None = None,
    **_kw: Any,
) -> Any:
    """Upload a workspace file synchronously and return the document ID.

    Performs the full upload flow (request signed URL -> PUT to S3 -> confirm)
    during tool execution so the agent receives the document ID immediately.
    """
    from pathlib import Path

    path = inputs.get('path', '')
    if not path:
        return {'error': 'Missing required parameter: path'}

    file_path = Path(path)
    if not file_path.exists():
        return {'error': f'File not found: {path}'}
    if not file_path.is_file():
        return {'error': f'Path is not a file: {path}'}

    filename = inputs.get('filename') or file_path.name
    mime_type = inputs.get('mime_type') or 'application/octet-stream'

    # Enforce single-document-per-task constraint.
    _dispatch_ctx = _dispatch_ctx or {}
    pending: list[dict] = _dispatch_ctx.get('pending_uploads', [])
    if pending:
        return {
            'error': 'Only one document upload is allowed per agent task. '
            'A document has already been uploaded.',
        }

    if (
        not task
        or not getattr(task, 'agent_task_id', None)
        or not getattr(task, 'auth_token', None)
    ):
        return {'error': 'Upload unavailable: missing agent task context.'}

    from app.services.agent.tools.upload_document import upload_document

    result = upload_document(
        path=str(file_path),
        agent_task_id=task.agent_task_id,
        auth_token=task.auth_token,
        filename=filename,
        mime_type=mime_type,
    )

    # Track successful uploads so subsequent calls are rejected.
    if 'error' not in result:
        pending.append(
            {
                'path': str(file_path),
                'filename': filename,
                'mime_type': mime_type,
            }
        )

    return result


def _dispatch_spawn_sub_agents(
    inputs: dict,
    *,
    task: TaskRequest,
    _dispatch_ctx: dict[str, Any] | None = None,
    **_kw: Any,
) -> Any:
    from app.services.agent.sub_agent import SubAgentSpec, spawn_sub_agents_parallel

    _dispatch_ctx = _dispatch_ctx or {}
    _specs = [SubAgentSpec(**s) for s in inputs['agents']]
    return spawn_sub_agents_parallel(
        parent_task=task,
        specs=_specs,
        parent_budget=_dispatch_ctx['parent_budget'],
        parent_remaining_rounds=_dispatch_ctx.get('remaining_rounds', 20),
        parent_scratch_pad=_dispatch_ctx.get('scratch_pad'),
        parent_eval_criteria=_dispatch_ctx.get('eval_criteria'),
    )


# ---------------------------------------------------------------------------
# Tool dispatch registry
# ---------------------------------------------------------------------------

# Registry of direct dispatchers keyed by ToolName.
# Each value is a callable(inputs, *, task, download_manifest, _dispatch_ctx, **kw).
_TOOL_DISPATCHERS: dict[str, Any] = {
    ToolName.BASH: lambda inputs, *, _dispatch_ctx=None, **_: bash.run_command(
        **{
            **inputs,
            'workdir': inputs.get('workdir')
            or (_dispatch_ctx or {}).get('workspace_dir'),
        },
    ),
    ToolName.PYTHON: _dispatch_python,
    ToolName.DOWNLOAD: lambda inputs, *, download_manifest=None, **_: (
        download.download_file(**inputs, manifest=download_manifest)
    ),
    ToolName.EXCEL_INSPECT: _dispatch_excel_inspect,
    ToolName.EXCEL_READ_RANGE: _dispatch_excel_read_range,
    ToolName.HTTP_CALL: _dispatch_http_call,
    ToolName.WEB_SEARCH: _dispatch_web_search,
    ToolName.WEB_FETCH: _dispatch_web_fetch,
    ToolName.SITE_TRAVERSE: _dispatch_site_traverse,
    ToolName.SPAWN_SUB_AGENT: _dispatch_spawn_sub_agent,
    ToolName.SPAWN_SUB_AGENTS: _dispatch_spawn_sub_agents,
    ToolName.UPLOAD_DOCUMENT: _dispatch_upload_document,
}


def dispatch_tool(
    tool_name: str,
    inputs: dict,
    *,
    task: TaskRequest,
    mcp_tools: list[dict] | None = None,  # noqa: ARG001
    download_manifest: Any | None = None,
    _dispatch_ctx: dict[str, Any] | None = None,
) -> Any:
    """Route a tool call to the correct implementation.

    Lookup order:
    1. Registry dict (direct tool name match)
    2. file_tools registry (``file_*`` tools)
    3. MCP tool prefix match
    4. Raise ``ValueError`` for unknown tools
    """
    _dispatch_ctx = _dispatch_ctx or {}

    # 1. Registry lookup
    dispatcher = _TOOL_DISPATCHERS.get(tool_name)
    if dispatcher is not None:
        return dispatcher(
            inputs,
            task=task,
            download_manifest=download_manifest,
            _dispatch_ctx=_dispatch_ctx,
        )

    # 2. file_tools fallback (file_excel_read, file_word_read, etc.)
    if tool_name in file_tools.TOOL_FUNCTIONS:
        return file_tools.TOOL_FUNCTIONS[tool_name](**inputs)

    # 3. MCP tool prefix match
    if mcp_client.is_mcp_tool(tool_name):
        inner_name = mcp_client.strip_mcp_prefix(tool_name)
        return mcp_client.call_tool(
            tool_name=inner_name,
            inputs=inputs,
            token=task.auth_token,
            task_id=task.task_id,
        )

    msg = f'Unknown tool: {tool_name!r}'
    raise ValueError(msg)


# ---------------------------------------------------------------------------
# Parallel MCP dispatch
# ---------------------------------------------------------------------------


def dispatch_mcp_batch_sync(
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
        # Single call -- no parallelism needed
        name, inputs, block_id = calls[0]
        try:
            result = dispatch_tool(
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
                dispatch_tool,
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


def is_empty_tool_output(output: Any) -> bool:
    """Return True if *output* is empty/null -- should not be cached."""
    if output is None:
        return True
    if output in ([], '', {}):
        return True
    # Structured error dicts from mcp_client (contain 'error' key)
    return isinstance(output, dict) and 'error' in output and 'hint' in output


def summarize_large_output(output_str: str, limit: int) -> str:
    """Intelligently truncate a large tool output string.

    - If the string is within *limit*, return as-is.
    - If it looks like a Python tool result dict whose ``stdout`` contains
      Docling JSON, extract only the text content.
    - Otherwise, apply head + tail truncation so the LLM sees the beginning
      and end of the output.
    """
    if len(output_str) <= limit:
        return output_str

    # Delegate to the unified readable-text extractor first.  It handles
    # both raw Docling JSON and Python tool output wrapping (dict with
    # 'stdout' containing Docling JSON).  This covers the failure mode
    # where ast.literal_eval chokes on large/escaped stdout strings.
    readable = _extract_readable_for_summary(output_str)
    if readable is not output_str and len(readable) < len(output_str):
        # Extraction succeeded — truncate the readable text to limit
        if len(readable) <= limit:
            return readable
        head = limit * 3 // 4
        tail = limit // 4 - 40
        return (
            readable[:head]
            + '\n\n... [truncated — extracted text too large] ...\n\n'
            + readable[-tail:]
        )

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


def _extract_readable_for_summary(content: str) -> str:
    """Extract readable text from *content* before summarization truncation.

    If the content is (or wraps) a Docling JSON document, extract just the
    text fields so the 6000-char summary window contains real document
    content rather than schema metadata.  Falls back to the original string
    when detection fails.
    """
    import ast as _ast_mod

    # Direct Docling JSON string
    extracted = try_extract_text_from_json_string(content)
    if extracted:
        return extracted

    # Python tool output: {'exit_code': ..., 'stdout': '<docling json>', ...}
    try:
        parsed = _ast_mod.literal_eval(content)
        if isinstance(parsed, dict) and 'stdout' in parsed:
            stdout = parsed['stdout']
            extracted = try_extract_text_from_json_string(stdout)
            if extracted:
                stderr = parsed.get('stderr', '')
                prefix = f'exit_code={parsed.get("exit_code", 0)}'
                if stderr and stderr.strip():
                    prefix += f'  stderr={stderr.strip()[:200]}'
                return f'{prefix}\n\n{extracted}'
    except (ValueError, SyntaxError):
        pass

    return content


# ---------------------------------------------------------------------------
# Tool result materialization
# ---------------------------------------------------------------------------

# MCP tool inner names whose output is *navigation metadata* (task lists,
# section structures, project overviews) rather than raw document content.
# The materializer uses a specialised prompt for these so that task names,
# IDs, linked files, and section structures are preserved instead of being
# dismissed as "irrelevant metadata."
_NAVIGATION_TOOLS: frozenset[str] = frozenset(
    {
        'get_tasks',
        'get_task',
        'list_sections',
        'get_project',
        'get_projects',
        'list_project_members',
    }
)

# Task comment tools get a DIFFERENT materialization prompt that preserves
# the full comment text bodies — comments often contain the direct answer.
_COMMENT_TOOLS: frozenset[str] = frozenset(
    {
        'list_task_comments',
    }
)

# Retrieval tools return RAG chunks — discovery data that points to source
# documents.  The materializer uses a prompt that flags document IDs the
# agent should download for full detail.
_RETRIEVAL_TOOLS: frozenset[str] = frozenset(
    {
        'retrieve_internal',
        'retrieve_external',
    }
)


_DOCLING_EXTRACT_TOOL = 'download_file_docling_extract'


def _build_summary_prompt(
    tool_name: str,
    task_description: str,
    summary_content: str,
) -> str:
    """Build the Haiku summary prompt for materialization."""
    _inner = (
        mcp_client.strip_mcp_prefix(tool_name)
        if mcp_client.is_mcp_tool(tool_name)
        else tool_name
    )
    _is_nav = _inner in _NAVIGATION_TOOLS
    _is_comment = _inner in _COMMENT_TOOLS
    _is_retrieval = _inner in _RETRIEVAL_TOOLS
    _is_docling_extract = tool_name == _DOCLING_EXTRACT_TOOL

    if _is_docling_extract:
        return (
            f'Given the question: "{task_description}"\n\n'
            'This is the extracted text from a downloaded document '
            '(OCR/Docling format). The document may be a tax form, '
            'financial statement, or legal document.\n\n'
            'Extract ALL data values from this content that could be '
            'relevant to answering the question:\n'
            '- ALL dollar amounts with their line/field labels\n'
            '- ALL percentages, ratios, and dates\n'
            '- Form type, form number, tax year, filing period\n'
            '- Entity names, EINs, SSNs, account numbers\n'
            '- Section/schedule/line references\n'
            '- Calculation breakdowns and component values\n\n'
            'CRITICAL: Do NOT skip values just because they seem '
            'unrelated — the downstream task may need any of them. '
            'Format as a bullet list of "field/label: value" pairs.\n\n'
            f'Content (first 6000 chars):\n{summary_content[:6000]}'
        )
    if _is_retrieval:
        return (
            f'Given the question: "{task_description}"\n\n'
            'This content contains RETRIEVAL RESULTS (RAG chunks) from a '
            'document search. These chunks are DISCOVERY data — they show '
            'which documents exist and what they contain at a high level, '
            'but may not include the full detail needed to answer the '
            'question.\n\n'
            'Extract:\n'
            '1. ALL relevant data values (amounts, dates, names, references)\n'
            '2. ALL document_id and chunk_id identifiers\n'
            '3. For each document referenced, note its filename/form type\n\n'
            'CRITICAL: End your summary with a section:\n'
            '** DOCUMENTS TO DOWNLOAD FOR FULL DATA **\n'
            'List each unique document_id + filename that may contain '
            'detailed breakdowns, line items, or supporting schedules '
            'needed to fully answer the question. These documents should '
            'be downloaded and parsed for authoritative values.\n\n'
            f'Content (first 6000 chars):\n{summary_content[:6000]}'
        )
    if _is_comment:
        return (
            f'Given the question: "{task_description}"\n\n'
            'This content contains TASK COMMENTS from a project '
            'management tool. Comments often contain the direct '
            'answer, analysis, rules, regulatory references, or '
            'critical context provided by team members.\n\n'
            'Extract ALL comment text bodies IN FULL, preserving:\n'
            '- The complete text of each comment (do NOT summarize '
            'or truncate comment bodies — they are primary data)\n'
            '- Author name for each comment\n'
            '- Any regulatory references, section numbers, rules, '
            'or amounts mentioned\n'
            '- Any linked file names and IDs mentioned in comments\n\n'
            'Flag comments whose content appears to directly answer '
            'the question with "** ANSWER CANDIDATE **".\n\n'
            'Format each comment as:\n'
            '- [Author]: <full comment text>\n\n'
            f'Content (first 6000 chars):\n{summary_content[:6000]}'
        )
    if _is_nav:
        return (
            f'Given the question: "{task_description}"\n\n'
            'This content is NAVIGATION METADATA from a project '
            'management tool (task lists, sections, project structure). '
            'It does NOT contain the answer directly — it contains '
            'pointers to WHERE the answer might be found.\n\n'
            'Extract a compact index of ALL items, preserving for each:\n'
            '- task/item name and ID\n'
            '- section name and ID\n'
            '- status, OTP code, or other classification fields\n'
            '- linked file names and IDs\n'
            '- any fields whose name relates to the question above\n\n'
            'Flag items whose name or description appears relevant to '
            'the question with "** RELEVANT **" so the agent knows '
            'which to follow up on with get_task or document download.\n\n'
            'Format as a bullet list. Include ALL IDs verbatim.\n\n'
            f'Content (first 6000 chars):\n{summary_content[:6000]}'
        )
    if task_description:
        return (
            f'Given the question: "{task_description}"\n\n'
            'Extract ALL content from this document that directly '
            'supports answering the question above. Relevant content '
            'includes:\n'
            '- Dollar amounts, percentages, dates, and numeric values\n'
            '- Rules, regulations, statutory references, and code sections '
            '(e.g. IRC §, Treas. Reg., ASC, GAAP references)\n'
            '- Methodology descriptions, calculation procedures, and '
            'formulas that explain HOW something is determined\n'
            '- Definitions, criteria, thresholds, and conditions\n'
            '- Entity names, jurisdictions, and classifications\n\n'
            'If the content contains a text paragraph explaining a rule, '
            'method, or procedure, reproduce it in full — do NOT dismiss '
            'it as "no relevant data" just because it lacks dollar amounts.\n\n'
            'Format as a bullet list of "field: value" pairs. '
            'IMPORTANT: If any value appears under a [N] citation '
            'header (e.g. [1], [2]), include that marker next to the '
            'value so the source is preserved.\n'
            'IMPORTANT: Always include document_id, task_id, '
            'project_id, chunk_id, original_filename, and any other '
            'identifier fields found in the content.'
            '\n\n'
            f'Content (first 6000 chars):\n{summary_content[:6000]}'
        )
    return (
        'Extract and list the key data values from this content: '
        'identifiers (EIN, SSN, account numbers), dollar amounts, '
        'dates, names, form numbers/types, and any other concrete '
        'values that a downstream task might need. Format as a '
        'bullet list of "field: value" pairs. Then in one sentence '
        'describe the document structure. '
        'IMPORTANT: If any value appears under a [N] citation '
        'header (e.g. [1], [2]), include that marker next to the '
        'value so the source is preserved.\n'
        'IMPORTANT: Always include document_id, task_id, '
        'project_id, chunk_id, original_filename, and any other '
        'identifier fields found in the content.'
        '\n\n'
        f'Content (first 6000 chars):\n{summary_content[:6000]}'
    )


def materialize_tool_result(
    content: str,
    tool_name: str,
    round_num: int,
    workspace_dir: str,
    call_budget: CallBudget | None,
    tracer: Any | None = None,
    parent_span: Any | None = None,
    task_description: str = '',
    materialization_cache: dict[str, str] | None = None,
) -> tuple[str, str]:
    """Write a large tool result to a workspace file and return a summary.

    The full content is persisted as a structured JSON file under
    ``{workspace_dir}/context/``.  A Haiku summary replaces the inline
    content in the conversation, reducing context pressure.

    When *task_description* is provided the summary prompt is scoped to
    the user's question so that only relevant values are extracted.

    Returns ``(replacement_content, summary)`` — the replacement string
    for the message content and the raw summary text (for scratch-pad
    auto-population).
    """
    if materialization_cache is None:
        materialization_cache = {}
    content_hash = _hashlib.sha256(content.encode()).hexdigest()[:8]
    safe_name = re.sub(r'[^a-zA-Z0-9_-]', '_', tool_name)
    filename = f'{safe_name}_{round_num}_{content_hash}.json'
    context_dir = _Path(workspace_dir) / _MATERIALIZATION_SUBDIR
    context_dir.mkdir(parents=True, exist_ok=True)
    file_path = str(context_dir / filename)

    # Check materialization cache first — skip Haiku if we've already
    # summarised the same content in a prior round.
    cached_summary = materialization_cache.get(content_hash)
    if cached_summary:
        logger.info(
            'Materialization cache hit for %s (hash=%s)', tool_name, content_hash
        )
        summary = cached_summary
    else:
        # Attempt Haiku summary
        summary = ''
        if has_budget(call_budget, 10):
            # Pre-process: extract readable text from Docling JSON so that
            # the 6000-char window contains actual content, not schema metadata.
            summary_content = _extract_readable_for_summary(content)
            summary_prompt = _build_summary_prompt(
                tool_name,
                task_description,
                summary_content,
            )
            try:
                mat_response = traced_llm_call(
                    model=_MATERIALIZATION_MODEL,
                    max_tokens=512,
                    messages=[{'role': 'user', 'content': summary_prompt}],
                    call_budget=call_budget,
                    tracer=tracer,
                    trace_name='materialize_summary',
                    parent_span=parent_span,
                )
                summary = extract_text(mat_response)
            except Exception:
                logger.debug(
                    'Haiku summary for materialization failed -- using prefix',
                    exc_info=True,
                )

        # Fallback summary if Haiku unavailable or failed
        if not summary.strip():
            summary = content[:500].replace('\n', ' ')

        # Store in cache for future dedup
        materialization_cache[content_hash] = summary.strip()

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

    _summary = summary.strip()

    # Detect retrieval tools — their results are discovery data, not final.
    _inner = (
        mcp_client.strip_mcp_prefix(tool_name)
        if mcp_client.is_mcp_tool(tool_name)
        else tool_name
    )
    _is_retrieval = _inner in _RETRIEVAL_TOOLS

    if _is_retrieval:
        result_content = (
            f'[Materialized to file: {file_path}]\n\n'
            f'Summary: {_summary}\n\n'
            'These are RETRIEVAL (RAG) results — discovery data only. '
            'Record key findings in your scratch pad extracted_values, '
            'then DOWNLOAD the source documents identified above to get '
            'the full data (line-item breakdowns, schedules, supporting '
            'details). Use mcp_get_document_ocr_download_url + download_file '
            'to retrieve the actual documents. Do NOT produce final output '
            'from retrieval summaries alone when detailed breakdowns are needed.'
        )
    else:
        result_content = (
            f'[Materialized to file: {file_path}]\n\n'
            f'Summary: {_summary}\n\n'
            'Record these values in your scratch pad extracted_values section. '
            'Use python3 to read the file only if the summary above is '
            'missing specific values you need.'
        )
    return result_content, _summary


# ---------------------------------------------------------------------------
# Multi-segment Docling summarization
# ---------------------------------------------------------------------------

_DOCLING_SEGMENT_SIZE = 5500  # chars per segment (leaves room for prompt)
_DOCLING_SEGMENT_OVERLAP = 500  # overlap to avoid missing boundary values
_DOCLING_MAX_SEGMENTS = 8  # cap Haiku calls per download
_DOCLING_MIN_BUDGET_FOR_MULTI = 15  # minimum remaining calls for multi-segment


def summarize_docling_segments(
    extracted_text: str,
    task_description: str,
    call_budget: Any | None,
    tracer: Any | None,
    parent_span: Any | None,
) -> str:
    """Summarize a large Docling document in multiple segments.

    Divides *extracted_text* into overlapping segments, summarizes each
    with a task-focused Haiku call, and concatenates the results.
    Falls back to head+tail sampling when budget is tight.
    """
    text_len = len(extracted_text)

    # Short text — single pass is sufficient
    if text_len <= _SUMMARY_SINGLE_PASS_LIMIT:
        return _single_segment_summary(
            extracted_text, task_description, call_budget, tracer, parent_span
        )

    # Budget-constrained fallback: head + tail sampling
    if not has_budget(call_budget, _DOCLING_MIN_BUDGET_FOR_MULTI):
        head = extracted_text[:4000]
        tail = extracted_text[-2000:]
        combined = head + '\n\n[... middle content omitted ...]\n\n' + tail
        return _single_segment_summary(
            combined, task_description, call_budget, tracer, parent_span
        )

    # Build overlapping segments
    segments: list[str] = []
    pos = 0
    while pos < text_len and len(segments) < _DOCLING_MAX_SEGMENTS:
        end = min(pos + _DOCLING_SEGMENT_SIZE, text_len)
        segments.append(extracted_text[pos:end])
        pos = end - _DOCLING_SEGMENT_OVERLAP
        if pos >= text_len:
            break

    # Summarize each segment
    segment_summaries: list[str] = []
    for i, segment in enumerate(segments):
        prompt = (
            f'Given the question: "{task_description}"\n\n'
            f'This is segment {i + 1}/{len(segments)} of a downloaded '
            f'document (Docling OCR format).\n\n'
            'Extract ALL values relevant to the question:\n'
            '- Dollar amounts, percentages, dates, numeric values\n'
            '- Form/schedule names, section/line references\n'
            '- Entity names, EINs, jurisdictions\n'
            '- Calculation details, methodology descriptions\n\n'
            'If this segment has no relevant content, reply with '
            '"[no relevant content in this segment]".\n\n'
            f'Content:\n{segment}'
        )
        try:
            resp = traced_llm_call(
                model=_MATERIALIZATION_MODEL,
                max_tokens=400,
                messages=[{'role': 'user', 'content': prompt}],
                call_budget=call_budget,
                tracer=tracer,
                trace_name=f'docling_segment_{i + 1}',
                parent_span=parent_span,
            )
            seg_summary = extract_text(resp).strip()
            if seg_summary and 'no relevant content' not in seg_summary.lower():
                segment_summaries.append(
                    f'[Segment {i + 1}/{len(segments)}]\n{seg_summary}'
                )
        except Exception:
            logger.debug(
                'Docling segment %d/%d summarization failed',
                i + 1,
                len(segments),
                exc_info=True,
            )

    if not segment_summaries:
        return extracted_text[:500].replace('\n', ' ')

    return '\n\n'.join(segment_summaries)


def _single_segment_summary(
    text: str,
    task_description: str,
    call_budget: Any | None,
    tracer: Any | None,
    parent_span: Any | None,
) -> str:
    """Single-pass Haiku summary of a short text segment."""
    if not has_budget(call_budget, 10):
        return text[:500].replace('\n', ' ')

    prompt = _build_summary_prompt(_DOCLING_EXTRACT_TOOL, task_description, text)
    try:
        resp = traced_llm_call(
            model=_MATERIALIZATION_MODEL,
            max_tokens=512,
            messages=[{'role': 'user', 'content': prompt}],
            call_budget=call_budget,
            tracer=tracer,
            trace_name='docling_single_summary',
            parent_span=parent_span,
        )
        return extract_text(resp).strip()
    except Exception:
        return text[:500].replace('\n', ' ')


# ---------------------------------------------------------------------------
# Tool cost tiers
# ---------------------------------------------------------------------------


def get_tool_cost_tier(name: str) -> str:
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


# ---------------------------------------------------------------------------
# Tool schema construction
# ---------------------------------------------------------------------------

# --- Lazy schema loaders (heavy modules) ---


def _get_excel_schemas() -> list[dict]:
    from app.services.agent.tools.excel_structure import (
        INSPECT_TOOL_SCHEMA,
        READ_RANGE_TOOL_SCHEMA,
    )

    return [INSPECT_TOOL_SCHEMA, READ_RANGE_TOOL_SCHEMA]


def _get_sub_agent_schemas() -> list[dict]:
    from app.services.agent.sub_agent import PARALLEL_TOOL_SCHEMA
    from app.services.agent.sub_agent import TOOL_SCHEMA as SUB_AGENT_SCHEMA

    return [SUB_AGENT_SCHEMA, PARALLEL_TOOL_SCHEMA]


def _get_http_schema() -> list[dict]:
    from app.services.agent.tools.http_tool import (
        TOOL_SCHEMA as _HTTP_SCHEMA,
    )

    return [_HTTP_SCHEMA]


def _get_web_search_schema() -> list[dict]:
    from app.services.agent.tools.web_search import (
        TOOL_SCHEMA as _WS_SCHEMA,
    )

    return [_WS_SCHEMA]


def _get_web_fetch_schema() -> list[dict]:
    from app.services.agent.tools.web_fetch import (
        TOOL_SCHEMA as _WF_SCHEMA,
    )

    return [_WF_SCHEMA]


def _get_site_traverse_schema() -> list[dict]:
    from app.services.agent.tools.site_traversal import (
        TOOL_SCHEMA as _ST_SCHEMA,
    )

    return [_ST_SCHEMA]


def _get_upload_document_schema() -> list[dict]:
    from app.services.agent.tools.upload_document import (
        TOOL_SCHEMA as _UD_SCHEMA,
    )

    return [_UD_SCHEMA]


# Registry of schema providers keyed by ToolName.
# Each value is a callable() -> list[dict] returning one or more schemas.
_TOOL_SCHEMA_REGISTRY: dict[str, Any] = {
    ToolName.BASH: lambda: [bash.TOOL_SCHEMA],
    ToolName.PYTHON: lambda: [python_tool.TOOL_SCHEMA],
    ToolName.DOWNLOAD: lambda: [download.TOOL_SCHEMA],
    ToolName.EXCEL_INSPECT: _get_excel_schemas,
    ToolName.EXCEL_READ_RANGE: _get_excel_schemas,
    ToolName.SPAWN_SUB_AGENT: _get_sub_agent_schemas,
    ToolName.HTTP_CALL: _get_http_schema,
    ToolName.WEB_SEARCH: _get_web_search_schema,
    ToolName.WEB_FETCH: _get_web_fetch_schema,
    ToolName.SITE_TRAVERSE: _get_site_traverse_schema,
    ToolName.UPLOAD_DOCUMENT: _get_upload_document_schema,
}


def build_tool_schemas(
    allowed_tools: list[str],
    mcp_tools: list[dict] | None = None,
) -> list[dict]:
    """Return the Anthropic tool schemas for the tools in *allowed_tools*.

    All MCP tools from the catalog are exposed to the agent -- the agent
    dynamically decides which tools to call based on schema descriptions.
    Tool descriptions are annotated with cost tiers for cost-aware selection.
    """
    schemas: list[dict] = []
    _seen_names: set[str] = set()

    def _add_unique(new_schemas: list[dict]) -> None:
        for s in new_schemas:
            name = s.get('name', '')
            if name and name not in _seen_names:
                _seen_names.add(name)
                schemas.append(s)

    # 1. Walk the registry for direct tool-name matches
    for tool_name, schema_provider in _TOOL_SCHEMA_REGISTRY.items():
        if tool_name in allowed_tools:
            _add_unique(schema_provider())

    # 2. file_tools: any tool starting with "file_" triggers inclusion
    if any(t.startswith('file_') for t in allowed_tools):
        _add_unique(file_tools.ALL_SCHEMAS)

    # 3. MCP tools
    if ToolName.MCP_CLIENT in allowed_tools and mcp_tools:
        _add_unique(mcp_client.mcp_tools_to_anthropic_schemas(mcp_tools))

    # 4. Always-present internal tools (scratch pad, history search, skill
    #    lookup, evidence ledger, and human-in-the-loop)
    _add_unique(
        [
            _SCRATCH_PAD_TOOL_SCHEMA,
            _SEARCH_HISTORY_TOOL_SCHEMA,
            _INSPECT_RETRIEVALS_TOOL_SCHEMA,
            _LOOKUP_SKILL_TOOL_SCHEMA,
            _EVIDENCE_TOOL_SCHEMA,
            _HUMAN_INPUT_TOOL_SCHEMA,
            _SUBMIT_OUTPUT_TOOL_SCHEMA,
        ]
    )

    # 5. Annotate each tool description with its cost tier
    for schema in schemas:
        name = schema.get('name', '')
        tier = get_tool_cost_tier(name)
        desc = schema.get('description', '')
        if desc and not desc.startswith('[Cost:'):
            schema['description'] = f'[Cost: {tier}] {desc}'

    return schemas
