"""Tool-block processing — extracted from core.py for maintainability.

Contains the inner loop that dispatches tool_use blocks (evidence, scratch
pad, MCP, sub-agent, etc.), the MCP batch processor, and output finalization.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import re as _re_mod
from dataclasses import dataclass
from pathlib import Path as _Path
from typing import Any

from app.core.constants import ToolName
from app.services.agent.core_api_client import get_core_api_client
from app.services.agent.json_utils import extract_json_object
from app.services.agent.llm_utils import (
    _strip_parsed,
    extract_text,
    has_budget,
    traced_llm_call,
)
from app.services.agent.tools import mcp_client

from .checks import (
    _check_scratch_pad_sufficiency_guard,
    _classify_error,
    _extract_async_id,
)
from .constants import (
    _ASYNC_MAX_POLLS,
    _CRITICAL_RETRIEVAL_THRESHOLD,
    _DOWNLOAD_URL_TOOL_PATTERNS,
    _EVIDENCE_TOOL_NAME,
    _HUMAN_INPUT_TOOL_NAME,
    _INSPECT_RETRIEVALS_TOOL_NAME,
    _LOOKUP_SKILL_TOOL_NAME,
    _LOW_RELEVANCE_REFIRE_THRESHOLD,
    _LOW_RELEVANCE_SCORE_THRESHOLD,
    _MATERIALIZATION_MODEL,
    _MATERIALIZATION_SUBDIR,
    _MATERIALIZATION_THRESHOLD,
    _MAX_CITATION_REJECTIONS,
    _MAX_METADATA_LEAK_REJECTIONS,
    _NEGATIVE_FINDING_MAX_LEN,
    _RAW_TRUNCATION_MIN_LEN,
    _RETRIEVAL_TOOL_NAMES,
    _SCRATCH_PAD_TOOL_NAME,
    _SEARCH_HISTORY_TOOL_NAME,
    _SMALL_FILE_MAX_ROWS,
    _SPIRAL_REPEAT_THRESHOLD,
    _SUBMIT_OUTPUT_TOOL_NAME,
    _SUMMARY_SINGLE_PASS_LIMIT,
    _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
)
from .dispatch import (
    dispatch_mcp_batch_sync,
    dispatch_tool,
    get_tool_cost_tier,
    is_empty_tool_output,
    materialize_tool_result,
    summarize_large_output,
)
from .evidence import (
    _finalize_citations_from_registry,
    _process_evidence_action,
    _register_and_inject_chunk_headers,
    _register_linked_documents,
    _register_web_source,
)
from .history import _search_conversation_history
from .recovery import (
    _is_valid_json,
    _recover_json_output,
    ensure_output_defaults,
)
from .types import ExecutionContext, ExecutionState

logger = logging.getLogger(__name__)

# Navigation tool names (inner, without MCP prefix).  These tools return
# structural metadata (task IDs, section names, linked file lists) — NOT
# answer content.  Their materialized summaries are stored in a separate
# scratch pad section ('navigation_metadata') to avoid inflating
# extracted_values_count and triggering false sufficiency signals.
_NAVIGATION_TOOL_NAMES = frozenset(
    {
        'get_tasks',
        'get_task',
        'list_sections',
        'get_project',
        'get_projects',
        'list_project_members',
    }
)

# Patterns indicating a materialization summary found nothing useful.
# Auto-capture should skip these to avoid polluting extracted_values.
_NEGATIVE_SUMMARY_PATTERNS = (
    'no relevant content',
    'no relevant data',
    'no relevant information',
    'nothing relevant',
    'no data found',
    'no matching',
    'does not contain',
    'not relevant to',
    'no useful content',
)


def _is_negative_summary(summary: str) -> bool:
    """Return True if a materialization summary indicates no relevant data."""
    if not summary or not summary.strip():
        return True
    lower = summary.lower().strip()
    # Short summaries that are entirely negative signals
    if len(lower) < 120:  # noqa: PLR2004
        return any(pat in lower for pat in _NEGATIVE_SUMMARY_PATTERNS)
    # Longer summaries: only reject if the first sentence is negative
    first_sentence = lower.split('.')[0]
    return any(pat in first_sentence for pat in _NEGATIVE_SUMMARY_PATTERNS)


# MCP inner tool names whose results carry high-value text content
# (comments) that should be auto-persisted to scratch pad.  This prevents
# the answer from being lost when the full tool result is evicted during
# context truncation.
_COMMENT_TOOLS: frozenset[str] = frozenset({'list_task_comments'})


def _auto_extract_comment_text(
    tool_name: str,
    raw_output: Any,
    scratch_pad: Any | None,
    round_num: int,
) -> None:
    """Extract comment text bodies from list_task_comments results.

    Task comments are a high-value data source — they often contain the
    direct answer, rules, references, or prior analysis.  This function
    persists comment bodies to a dedicated scratch pad section so they
    survive context truncation.
    """
    if scratch_pad is None:
        return

    inner_name = (
        mcp_client.strip_mcp_prefix(tool_name)
        if mcp_client.is_mcp_tool(tool_name)
        else tool_name
    )
    if inner_name not in _COMMENT_TOOLS:
        return

    # Parse the output
    data = raw_output
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except (json.JSONDecodeError, ValueError):
            return
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict) and item.get('type') == 'text':
                with contextlib.suppress(json.JSONDecodeError, ValueError):
                    data = json.loads(item['text'])
                break

    if not isinstance(data, dict):
        return

    # Extract comments from various response shapes
    comments = data.get('comments', data.get('data', []))
    if isinstance(comments, dict):
        comments = comments.get('comments', [])
    if not isinstance(comments, list):
        return

    lines: list[str] = []
    for comment in comments[:20]:  # cap to avoid bloat
        if not isinstance(comment, dict):
            continue
        # Extract author and text
        _author_field = comment.get('author')
        if isinstance(_author_field, dict):
            author = (
                comment.get('authorName')
                or comment.get('author_name')
                or _author_field.get('name', '')
            )
        else:
            author = (
                comment.get('authorName')
                or comment.get('author_name')
                or (str(_author_field) if _author_field else '')
            )
        text = comment.get('text', comment.get('content', comment.get('body', '')))
        if not text or not isinstance(text, str):
            continue
        # Truncate very long comments but keep substance
        text_clean = text.strip()[:1000]
        author_str = f' ({author})' if author else ''
        lines.append(f'- Comment{author_str}: {text_clean}')

    if not lines:
        return

    section_content = f'[task comments @ round {round_num}]\n' + '\n'.join(lines)
    scratch_pad.append_section('_task_comments', section_content, round_num)
    # Also flag in extracted_values so it's visible in the authoritative section
    scratch_pad.append_section(
        'extracted_values',
        f'[task comments — {len(lines)} comment(s) found, see _task_comments section]',
        round_num,
    )
    logger.info(
        'Auto-extracted %d comment text(s) from %s into scratch pad',
        len(lines),
        tool_name,
    )


# ---------------------------------------------------------------------------
# Auto-extract Docling content from downloaded files
# ---------------------------------------------------------------------------

_DOCLING_EXTRACT_SCRATCH_PAD_MAX = 3000  # max chars for scratch pad capture

# Sentinel value set as _mat_summary when the Docling hook has already
# materialized and captured the content — prevents redundant auto-capture.
_DOCLING_AUTO_EXTRACTED_SENTINEL = '[docling-auto-extracted]'


def _auto_extract_docling_download(
    output: dict,
    *,
    scratch_pad: Any | None,
    round_num: int,
    workspace_dir: str | None,
    call_budget: Any | None,
    tracer: Any | None,
    parent_span: Any | None,
    task_description: str,
    materialization_cache: dict[str, str] | None,
) -> str | None:
    """Auto-extract text from a downloaded Docling JSON file.

    Called after ``download_file`` succeeds.  If the downloaded file is
    Docling JSON, extracts text content, materializes it, summarizes it
    (multi-segment for large docs), and persists to scratch pad.

    Returns an augmented result-content string to replace the download
    metadata, or ``None`` if the file is not Docling JSON.
    """
    if not isinstance(output, dict):
        return None

    file_path = output.get('path')
    if not file_path:
        return None

    from app.services.agent.tools.docling_utils import extract_text_from_docling_file

    extracted_text = extract_text_from_docling_file(file_path)
    if not extracted_text:
        return None  # not Docling JSON, or extraction failed

    logger.info(
        'Auto-extracted %d chars of text from Docling download: %s',
        len(extracted_text),
        file_path,
    )

    filename = output.get('filename', 'unknown')
    size_bytes = output.get('size_bytes', 0)

    # --- Materialize extracted text to workspace file ---
    mat_summary = ''
    result_body = ''
    if workspace_dir:
        mat_content = f'[Docling text extracted from {filename}]\n{extracted_text}'
        result_body, mat_summary = materialize_tool_result(
            content=mat_content,
            tool_name='download_file_docling_extract',
            round_num=round_num,
            workspace_dir=workspace_dir,
            call_budget=call_budget,
            tracer=tracer,
            parent_span=parent_span,
            task_description=task_description,
            materialization_cache=materialization_cache,
        )

    # --- Multi-segment summarization for large documents ---
    if len(extracted_text) > _SUMMARY_SINGLE_PASS_LIMIT and not mat_summary.strip():
        from .dispatch import summarize_docling_segments

        mat_summary = summarize_docling_segments(
            extracted_text,
            task_description,
            call_budget,
            tracer,
            parent_span,
        )

    # If materialization didn't happen, build inline preview
    if not result_body:
        preview = summarize_large_output(extracted_text, 4000)
        result_body = f'[Docling text auto-extracted from {filename}]\n\n{preview}'

    # Build augmented download result
    augmented = (
        f'Downloaded: {filename} ({size_bytes:,} bytes) → {file_path}\n\n'
        f'** DOCLING DOCUMENT — TEXT AUTO-EXTRACTED **\n\n'
        f'{result_body}'
    )

    # --- Persist to scratch pad ---
    if scratch_pad is not None and mat_summary.strip():
        sp_content = (
            f'[downloaded document: {filename} @ round {round_num}]\n'
            f'{mat_summary[:_DOCLING_EXTRACT_SCRATCH_PAD_MAX]}'
        )
        scratch_pad.append_section('extracted_values', sp_content, round_num)
        logger.info(
            'Auto-captured Docling download to scratch pad (%d chars)',
            len(sp_content),
        )
    elif scratch_pad is not None and extracted_text:
        sp_content = (
            f'[downloaded document: {filename} @ round {round_num}]\n'
            f'{extracted_text[:_DOCLING_EXTRACT_SCRATCH_PAD_MAX]}'
        )
        scratch_pad.append_section('extracted_values', sp_content, round_num)

    return augmented


# ---------------------------------------------------------------------------
# Retrieval preview helpers (used by inspect_retrievals tool)
# ---------------------------------------------------------------------------


def _format_retrieval_preview(raw_output: Any, max_chunks: int = 5) -> str:
    """Format a compact preview of retrieval results for the agent."""
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)

        chunks = data.get('chunks', []) if isinstance(data, dict) else []
        lines = []
        for chunk in chunks[:max_chunks]:
            cid = chunk.get('chunk_id', '?')[:12]
            doc = chunk.get('original_filename', '?')
            page = chunk.get('page_number', '?')
            section = chunk.get('section_header', '')
            jurisdiction = chunk.get('jurisdiction', '')
            entity = chunk.get('entity_name', '')
            content_preview = chunk.get('content', '')[:150].replace('\n', ' ')
            meta_parts = [f'doc={doc}', f'page={page}']
            if section:
                meta_parts.append(f'section={section}')
            if jurisdiction:
                meta_parts.append(f'jurisdiction={jurisdiction}')
            if entity:
                meta_parts.append(f'entity={entity}')
            score = chunk.get('score', chunk.get('relevance_score', ''))
            if score:
                meta_parts.append(f'score={score}')
            lines.append(
                f'  [{cid}] {" | ".join(meta_parts)}\n    {content_preview}...'
            )
        if len(chunks) > max_chunks:
            lines.append(f'  ... and {len(chunks) - max_chunks} more chunks')
        return '\n'.join(lines) if lines else '  (no chunks)'
    except Exception:
        return '  (unable to parse retrieval result)'


def _count_retrieval_chunks(raw_output: Any) -> int:
    """Count the number of chunks in a retrieval result (0 for errors)."""
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)
        return len(data.get('chunks', [])) if isinstance(data, dict) else 0
    except Exception:
        return 0


_SUB_THRESHOLD_CAPTURE_MAX = 3000  # max chars for compact scratch pad capture
_SUB_THRESHOLD_MIN_SCORE = 0.30  # only capture chunks above this score


def _compact_retrieval_for_scratch_pad(
    raw_output: Any,
    query: str,
) -> str:
    """Build a compact text summary of retrieval chunks for scratch pad.

    Extracts text content from chunks scoring above the minimum threshold,
    truncated to _SUB_THRESHOLD_CAPTURE_MAX chars total.  Returns empty
    string if no relevant chunks found.
    """
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)
        if not isinstance(data, dict):
            return ''

        chunks = data.get('chunks', [])
        if not chunks:
            return ''

        # Filter to chunks with reasonable relevance
        relevant: list[tuple[float, str]] = []
        for chunk in chunks:
            score = 0.0
            raw_score = chunk.get('score', chunk.get('relevance_score'))
            if raw_score is not None:
                with contextlib.suppress(ValueError, TypeError):
                    score = float(raw_score)
            if score < _SUB_THRESHOLD_MIN_SCORE:
                continue
            text = chunk.get('text', chunk.get('content', ''))
            if isinstance(text, str) and text.strip():
                relevant.append((score, text.strip()))

        if not relevant:
            return ''

        # Sort by score descending, take top chunks within char budget
        relevant.sort(key=lambda x: x[0], reverse=True)
        parts: list[str] = []
        if query:
            parts.append(f'[query: {query[:80]}]')
        total = 0
        for _score, text in relevant:
            snippet = text[:600]
            if total + len(snippet) > _SUB_THRESHOLD_CAPTURE_MAX:
                remaining = _SUB_THRESHOLD_CAPTURE_MAX - total
                if remaining > 100:  # noqa: PLR2004
                    parts.append(snippet[:remaining] + '...')
                break
            parts.append(snippet)
            total += len(snippet)

        return '\n'.join(parts)
    except Exception:
        return ''


_DIGEST_CONTENT_SNIPPET_LEN = 800  # chars of chunk content in per-chunk digest


def _parse_retrieval_json(raw_output: Any) -> dict:
    """Parse raw MCP output into a retrieval result dict.

    Handles the three formats used by the MCP transport layer:
    list-of-content-blocks, raw JSON string, or already-parsed dict.
    Returns an empty dict on parse failure.
    """
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _summarize_chunk_content(
    content: str,
    task_description: str,
    chunk_index: int,
    total_chunks: int,
    call_budget: Any | None,
    tracer: Any | None,
    parent_span: Any | None,
) -> str:
    """Summarize a single retrieval chunk's content via Haiku.

    Extracts ALL relevant information (values, references, entities,
    methodology descriptions) from the chunk, not just the first N chars.
    Falls back to snippet truncation when budget is exhausted.
    """
    if not content or not content.strip():
        return ''

    # Budget-constrained fallback: return expanded snippet
    if not has_budget(call_budget, 5):
        snippet = content[:_DIGEST_CONTENT_SNIPPET_LEN].replace('\n', ' ').strip()
        if len(content) > _DIGEST_CONTENT_SNIPPET_LEN:
            snippet += '...'
        return snippet

    # Short content doesn't need summarization
    if len(content) <= _DIGEST_CONTENT_SNIPPET_LEN:
        return content.replace('\n', ' ').strip()

    prompt = (
        f'Given the question: "{task_description}"\n\n'
        f'This is retrieval chunk {chunk_index}/{total_chunks} from a '
        'document search. Extract ALL information from this chunk that '
        'could be relevant:\n'
        '- ALL dollar amounts with their labels/line references\n'
        '- ALL percentages, ratios, dates, and numeric values\n'
        '- Entity names, EINs, jurisdictions, tax years\n'
        '- Form/schedule/section/line references\n'
        '- Calculation breakdowns, methodology descriptions\n'
        '- Category names, adjustment types, deduction types\n\n'
        'CRITICAL: Preserve EXACT numeric values — do NOT round or '
        'summarize amounts. If the chunk contains a table or list, '
        'reproduce every row with its label and value.\n'
        'If the chunk has no relevant content, reply with '
        '"[no relevant content]".\n\n'
        f'Chunk content:\n{content[:6000]}'
    )
    try:
        resp = traced_llm_call(
            model=_MATERIALIZATION_MODEL,
            max_tokens=400,
            messages=[{'role': 'user', 'content': prompt}],
            call_budget=call_budget,
            tracer=tracer,
            trace_name=f'chunk_summary_{chunk_index}',
            parent_span=parent_span,
        )
        summary = extract_text(resp).strip()
        if summary and 'no relevant content' not in summary.lower():
            return summary
    except Exception:
        logger.debug(
            'Haiku chunk summary %d/%d failed — using snippet',
            chunk_index,
            total_chunks,
            exc_info=True,
        )

    # Fallback: expanded snippet
    snippet = content[:_DIGEST_CONTENT_SNIPPET_LEN].replace('\n', ' ').strip()
    if len(content) > _DIGEST_CONTENT_SNIPPET_LEN:
        snippet += '...'
    return snippet


def _materialize_retrieval_digest(
    raw_output: Any,
    output_str: str,
    tool_name: str,
    round_num: int,
    workspace_dir: str,
    query: str,
    call_budget: Any | None = None,
    tracer: Any | None = None,
    parent_span: Any | None = None,
    task_description: str = '',
) -> tuple[str, str]:
    """Write retrieval results to a workspace file and build a per-chunk digest.

    Each chunk is summarized by Haiku to extract ALL relevant information
    (dollar amounts, references, entities, methodology) from the full chunk
    content — not just a blind 300-char truncation.  Falls back to snippet
    truncation when Haiku budget is exhausted.

    The full JSON is written to the workspace file so the agent can use
    Python to extract exact values when needed.

    Returns ``(result_content, digest_text)`` — the replacement string
    for the conversation content and the digest text for scratch-pad
    auto-population.
    """
    # ---- Write full JSON to workspace file ----
    content_hash = hashlib.sha256(output_str.encode()).hexdigest()[:8]
    safe_name = _re_mod.sub(r'[^a-zA-Z0-9_-]', '_', tool_name)
    filename = f'{safe_name}_{round_num}_{content_hash}.json'
    context_dir = _Path(workspace_dir) / _MATERIALIZATION_SUBDIR
    context_dir.mkdir(parents=True, exist_ok=True)
    file_path = str(context_dir / filename)

    with _Path(file_path).open('w', encoding='utf-8') as f:
        f.write(output_str)

    logger.info(
        'Materialized retrieval digest %s (%d chars) to %s',
        tool_name,
        len(output_str),
        file_path,
    )

    # ---- Parse chunks and build per-chunk digest ----
    data = _parse_retrieval_json(raw_output)
    chunks = data.get('chunks', [])

    lines: list[str] = [
        f'Retrieved {len(chunks)} chunks for: "{query[:100]}"',
        f'Full JSON: {file_path}',
        '',
    ]

    for i, chunk in enumerate(chunks):
        # Score
        score = 0.0
        raw_score = chunk.get('score', chunk.get('relevance_score'))
        if raw_score is not None:
            with contextlib.suppress(ValueError, TypeError):
                score = float(raw_score)

        # Metadata fields
        fname = chunk.get('original_filename', 'unknown')
        page = chunk.get('page_number')
        doc_cat = chunk.get('document_category', '')
        jurisdiction = chunk.get('jurisdiction', '')
        tax_year = chunk.get('tax_year', '')
        content = chunk.get('content', chunk.get('text', ''))

        # Build header: [N] (score) filename | page | category | jurisdiction year
        header_parts = [f'({score:.2f})', str(fname)]
        if page is not None:
            header_parts.append(f'p.{page}')
        if doc_cat:
            header_parts.append(str(doc_cat))
        if jurisdiction:
            header_parts.append(str(jurisdiction))
        if tax_year:
            header_parts.append(str(tax_year))
        header = ' | '.join(header_parts)
        lines.append(f'[{i + 1}] {header}')

        # Per-chunk Haiku summary (extracts all relevant info from full
        # content) with fallback to snippet truncation.
        if isinstance(content, str) and content.strip():
            chunk_summary = _summarize_chunk_content(
                content=content,
                task_description=task_description,
                chunk_index=i + 1,
                total_chunks=len(chunks),
                call_budget=call_budget,
                tracer=tracer,
                parent_span=parent_span,
            )
            if chunk_summary:
                lines.append(f'    {chunk_summary}')

        lines.append('')

    lines.append(
        'Record findings in scratch pad before the next retrieval. '
        'Use Python to read the full JSON if you need additional detail.'
    )

    digest = '\n'.join(lines)
    result_content = digest
    return result_content, digest


def _extract_chunk_scores(raw_output: Any) -> list[float]:
    """Extract numeric relevance scores from retrieval chunks.

    Returns an empty list when the output cannot be parsed or contains no
    chunks — callers should treat this as a "low relevance" result.
    """
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)
        if not isinstance(data, dict):
            return []
        scores: list[float] = []
        for chunk in data.get('chunks', []):
            raw = chunk.get('score', chunk.get('relevance_score'))
            if raw is not None:
                with contextlib.suppress(ValueError, TypeError):
                    scores.append(float(raw))
    except Exception:
        return []
    else:
        return scores


# ---------------------------------------------------------------------------
# ToolBlockResult — returned by process_response_blocks()
# ---------------------------------------------------------------------------


@dataclass
class ToolBlockResult:
    tool_results: list[dict]
    tool_calls_summary: list[dict]
    has_tool_use: bool
    pending_mcp: list[tuple[Any, str]]
    final_output: Any = None
    output_accepted: bool = False


# ---------------------------------------------------------------------------
# process_response_blocks() — the ``for block in response.content`` loop
# ---------------------------------------------------------------------------


def process_response_blocks(
    response_content: list,
    *,
    ctx: ExecutionContext,
    state: ExecutionState,
    round_num: int,
    step_number: int,
    web_search_breaker: Any,
    error_cb_threshold: int,
    reasoning_summary_limit: int,
) -> ToolBlockResult:
    """Process every block in the LLM response.

    Handles tool_use blocks (evidence, scratch pad, history search, skill
    lookup, HIL, sub-agent, MCP deferral, non-MCP dispatch) and text blocks.
    Returns a :class:`ToolBlockResult` with accumulated tool results, summary,
    MCP blocks to batch, and output state.
    """
    # ---- Local aliases from ctx and state (mirrors core.py) ----------------
    plan = ctx.plan
    task = ctx.task
    skill = ctx.skill
    tracer = ctx.tracer
    mcp_tools = ctx.mcp_tools
    download_manifest = ctx.download_manifest
    scratch_pad = ctx.scratch_pad
    workspace_dir = ctx.workspace_dir
    parent_span = ctx.parent_span
    max_tool_rounds = ctx.max_tool_rounds
    max_mcp_calls = ctx.max_mcp_calls
    tool_result_limit = ctx.tool_result_limit

    _async_get_tools = ctx.async_get_tools
    _async_create_tools = ctx.async_create_tools

    budget = skill.execution_budget
    call_budget = ctx.call_budget

    _chunk_registry = state.evidence.chunk_registry
    _citation_registry = state.evidence.citation_registry

    _seen_tool_calls = state.calls.seen_tool_calls
    _repeat_counts = state.calls.repeat_counts
    sub_agent_counter = state.calls.sub_agent_counter
    python_call_cache = state.cache.python_call_cache
    download_call_cache = state.cache.download_call_cache
    _retrieval_cache = state.cache.retrieval_cache
    _materialization_cache = state.cache.materialization_cache
    python_opened_paths = state.cache.python_opened_paths
    _pending_uploads = state.pending_uploads

    _async_poll_counts = state.async_state.async_poll_counts
    _async_create_rounds = state.async_state.async_create_rounds

    _tool_error_streak = state.circuit_breaker.tool_error_streak
    _disabled_tools = state.circuit_breaker.disabled_tools

    _pinned_skills = state.pinned_skills
    progress_tracker = state.progress_tracker

    # ---- Accumulators ------------------------------------------------------
    tool_results: list[dict] = []
    tool_calls_summary: list[dict] = []
    has_tool_use = False
    _pending_mcp: list[tuple[Any, str]] = []
    final_output: Any = None
    _output_accepted = False
    last_tool_output = state.output.last_tool_output
    # mcp_calls is a primitive — track locally and write back at the end
    _mcp_calls = state.calls.mcp_calls

    for block in response_content:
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
                            state.evidence.step_ledger_entries,
                            state.evidence.step_ledger_gaps,
                            citation_registry=_citation_registry,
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
                        state.evidence.step_ledger_entries,
                        state.evidence.step_ledger_gaps,
                        citation_registry=_citation_registry,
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

            # --- Submit output tool (structured output capture) ---
            if block.name == _SUBMIT_OUTPUT_TOOL_NAME:
                import re as _re

                from pydantic import ValidationError as _ValErr

                from app.schemas.types import AgentOutput as _AgentOutput

                try:
                    _validated = _AgentOutput.model_validate(block.input)

                    # Reject output with leaked chunk metadata.
                    _has_metadata_leak = bool(
                        _re.search(
                            r'chunk_id=[0-9a-fA-F]',
                            _validated.output_text,
                        )
                    )
                    if (
                        _has_metadata_leak
                        and state.calls.metadata_leak_rejections
                        < _MAX_METADATA_LEAK_REJECTIONS
                    ):
                        state.calls.metadata_leak_rejections += 1
                        _leak_msg = (
                            'VALIDATION_ERROR: output_text contains raw '
                            'chunk metadata (chunk_id=). Use only the '
                            'pre-assigned [N] citation markers shown in '
                            'chunk headers. Never include chunk_id, '
                            'score, or Source: lines in output_text.'
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _leak_msg,
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'VALIDATION_ERROR (leaked metadata)',
                            }
                        )
                        logger.info(
                            'submit_output rejected for leaked metadata '
                            '(attempt %d/%d)',
                            state.calls.metadata_leak_rejections,
                            _MAX_METADATA_LEAK_REJECTIONS,
                        )
                        continue

                    # Reject output missing [N] citation markers when
                    # the citation registry has registered sources.
                    _has_markers = bool(_re.search(r'\[\d+\]', _validated.output_text))
                    if (
                        not _has_markers
                        and len(_citation_registry) > 0
                        and state.calls.citation_rejections < _MAX_CITATION_REJECTIONS
                    ):
                        state.calls.citation_rejections += 1
                        _cite_msg = (
                            'VALIDATION_ERROR: output_text contains no [N] '
                            'citation markers but you retrieved sources with '
                            'pre-assigned markers. Re-read your scratch pad '
                            '— each extracted value has a [N] marker from '
                            'its source. Add these markers after each sourced '
                            'claim (e.g. "$123,456 [1]").'
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _cite_msg,
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'VALIDATION_ERROR (missing citations)',
                            }
                        )
                        logger.info(
                            'submit_output rejected for missing citations '
                            '(attempt %d/%d)',
                            state.calls.citation_rejections,
                            _MAX_CITATION_REJECTIONS,
                        )
                        continue

                    final_output = _validated.model_dump()
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': 'Output accepted.',
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': f'accepted ({len(_validated.output_text)} chars)',
                        }
                    )
                    logger.info(
                        'submit_output accepted (%d chars, %d citations, %d docs)',
                        len(_validated.output_text),
                        len(_validated.citations),
                        len(_validated.output_docs),
                    )
                    _output_accepted = True
                except _ValErr as _ve:
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': f'VALIDATION_ERROR: {_ve}',
                            'is_error': True,
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': 'VALIDATION_ERROR',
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
                    state.calls.retrievals_since_last_write = 0
                    result_text = (
                        f'Section "{sp_section}" written ({len(sp_content)} chars).'
                    )

                    # Detect negative-only writes to extracted_values.
                    # If the agent writes "nothing found" / "no data" /
                    # "empty" but has previously retrieved content, nudge
                    # it to write the actual content instead.
                    _is_negative = False
                    if sp_section == 'extracted_values' and sp_content:
                        _neg_patterns = (
                            'nothing found',
                            'no relevant',
                            'no data',
                            'empty',
                            'not found',
                            'no results',
                            'no information',
                            'could not find',
                            'unable to find',
                        )
                        _content_lower = sp_content.lower().strip()
                        _is_negative = len(
                            sp_content.strip()
                        ) < _NEGATIVE_FINDING_MAX_LEN and any(
                            p in _content_lower for p in _neg_patterns
                        )
                        if _is_negative:
                            result_text += (
                                '\n\nWARNING: You wrote a negative finding '
                                '("nothing found") to extracted_values. '
                                'Before concluding nothing was found, review '
                                'the text you retrieved. If any of it '
                                'directly answers the task question (specific '
                                'values, facts, or conclusions asked for), '
                                'write those findings as concise entries. '
                                'Do not dump entire paragraphs — extract '
                                'only the relevant data points.'
                            )

                    # Synthesis nudge: when extracted_values grows past a
                    # meaningful threshold, prompt the agent to check
                    # whether it already has enough data to produce output
                    # rather than continuing to retrieve.
                    if sp_section == 'extracted_values' and not _is_negative:
                        _ev_after = scratch_pad.extracted_values_count()
                        if _ev_after >= 5:  # noqa: PLR2004
                            result_text += (
                                f'\n\nSYNTHESIS CHECK: You now have '
                                f'{_ev_after} extracted values. Before '
                                f'doing more retrieval, CHECK whether these '
                                f'values already answer the task question. '
                                f'If they do, call submit_output NOW — do '
                                f'not search for more data. Producing output '
                                f'with available data is always better than '
                                f'exhausting your budget on retrieval.'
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

                elif sp_action == 'replace_section' and scratch_pad is not None:
                    scratch_pad.replace_section(sp_section, sp_content, round_num)
                    state.calls.retrievals_since_last_write = 0
                    result_text = (
                        f'Section "{sp_section}" replaced ({len(sp_content)} chars).'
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

                elif sp_action == 'append_section' and scratch_pad is not None:
                    scratch_pad.append_section(sp_section, sp_content, round_num)
                    state.calls.retrievals_since_last_write = 0
                    total = len(scratch_pad.read_section(sp_section))
                    result_text = f'Appended to "{sp_section}" ({total} chars total).'

                    # Synthesis nudge for appends to extracted_values
                    if sp_section == 'extracted_values':
                        _ev_after = scratch_pad.extracted_values_count()
                        if _ev_after >= 5:  # noqa: PLR2004
                            result_text += (
                                f'\n\nSYNTHESIS CHECK: You now have '
                                f'{_ev_after} extracted values. Check '
                                f'whether these already answer the task '
                                f'question before doing more retrieval.'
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
                            'content': sp_text or f'(section "{sp_section}" is empty)',
                        }
                    )

                elif sp_action == 'read_all':
                    if scratch_pad is not None:
                        # Compact extracted_values first to avoid bloated
                        # read_all responses that get immediately evicted.
                        scratch_pad.compact_extracted_values()
                        # Use compact summary with a size cap to prevent
                        # oversized responses that get immediately evicted
                        # from context, creating a read_all → eviction loop.
                        sp_text = scratch_pad.to_compact_summary(max_chars=4000)
                    else:
                        sp_text = ''
                    tracer.tool_call(
                        tool='scratch_pad',
                        inputs=block.input,
                        output={'content': sp_text},
                        parent=parent_span,
                    )
                    _ev_count = (
                        scratch_pad.extracted_values_count() if scratch_pad else 0
                    )
                    _trust_note = ''
                    if _ev_count > 0:
                        _trust_note = (
                            f'\n\n[{_ev_count} extracted values recorded '
                            f'above. These values answer your task — '
                            f'produce your final output using them. '
                            f'Do NOT re-retrieve.]\n\n'
                            f'TIP: Use scratch_pad(action="read_section", '
                            f'section="extracted_values") for targeted '
                            f'access to specific data sections.'
                        )
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                (sp_text or '(scratch pad is empty)') + _trust_note
                            ),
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
                        sp_text = scratch_pad.to_compact_summary(max_chars=4000)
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
                search_failure_limit = 3
                total_search_limit = 5
                state.calls.total_search_calls += 1
                # Circuit breaker: trip on consecutive failures OR total
                # search cap.  The total cap prevents the spiral where
                # successful searches return data that gets evicted on the
                # next truncation, prompting yet another search.
                _search_tripped = (
                    state.calls.consecutive_search_failures >= search_failure_limit
                    or state.calls.total_search_calls > total_search_limit
                )
                if _search_tripped:
                    _sp_ev = (
                        scratch_pad.extracted_values_count()
                        if scratch_pad is not None
                        else 0
                    )
                    _nav_hint = ''
                    if scratch_pad is not None:
                        _nav_data = scratch_pad.read_section('navigation_metadata')
                        if _nav_data:
                            _nav_hint = (
                                ' Navigation metadata (task IDs, linked files) '
                                'is also in scratch pad under '
                                'navigation_metadata.'
                            )
                    search_result = (
                        f'SEARCH DISABLED: You have used '
                        f'{state.calls.total_search_calls} of '
                        f'{total_search_limit} allowed searches. '
                        f'The data you need is either in your scratch pad '
                        f'({_sp_ev} extracted values) or must be '
                        f're-retrieved with a tool call (e.g. '
                        f'mcp_retrieve_internal, python3).{_nav_hint} '
                        f'Call scratch_pad(action="read_all") and '
                        f'produce your output from available data.'
                    )
                elif workspace_dir:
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
                    # Track consecutive failures
                    if 'No matches found' in search_result:
                        state.calls.consecutive_search_failures += 1
                    else:
                        state.calls.consecutive_search_failures = 0
                else:
                    search_result = 'Conversation history storage is not available.'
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

            # --- Inspect past retrievals (handled locally) ---
            if block.name == _INSPECT_RETRIEVALS_TOOL_NAME:
                _ir_filter = block.input.get('query_filter', '').lower()
                _ir_entries: list[str] = []
                for _ir_idx, (_ir_q, _ir_res) in enumerate(_retrieval_cache.items()):
                    if _ir_filter and _ir_filter not in _ir_q:
                        continue
                    _ir_chunks_preview = _format_retrieval_preview(
                        _ir_res, max_chunks=5
                    )
                    _ir_entries.append(
                        f'[{_ir_idx}] query="{_ir_q}"\n{_ir_chunks_preview}'
                    )
                _ir_result = (
                    '\n\n'.join(_ir_entries)
                    if _ir_entries
                    else 'No retrievals found in this session.'
                )
                tool_results.append(
                    {
                        'type': 'tool_result',
                        'tool_use_id': block.id,
                        'content': _ir_result,
                    }
                )
                tool_calls_summary.append(
                    {
                        'tool': block.name,
                        'result': f'{len(_ir_entries)} retrievals listed',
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
            if block.name == _HUMAN_INPUT_TOOL_NAME:
                _hil_question = block.input.get('question', '')
                _hil_options = block.input.get('options') or None
                _hil_context = block.input.get('context') or None
                _hil_timeout = block.input.get('timeout_seconds') or 300

                _hil_metadata: dict | None = None
                if _hil_context:
                    _hil_metadata = {'context': _hil_context}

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
                if sub_agent_counter['count'] + _agent_count > budget.max_sub_agents:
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
                    _sp_ev_count_mcp = (
                        scratch_pad.extracted_values_count()
                        if scratch_pad is not None
                        else 0
                    )
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                f'MCP CALL LIMIT: You have made {max_mcp_calls} '
                                'MCP calls — no more MCP tools can be called. '
                                'You MUST call submit_output NOW with the data '
                                'you already have'
                                + (
                                    f' ({_sp_ev_count_mcp} extracted values in '
                                    'your scratch pad).'
                                    if _sp_ev_count_mcp > 0
                                    else '.'
                                )
                                + ' Set requires_human_review: true for any gaps.'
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
            _call_key = (
                f'{block.name}:{json.dumps(block.input, sort_keys=True, default=str)}'
            )
            if _call_key in _seen_tool_calls:
                _repeat_counts[_call_key] = _repeat_counts.get(_call_key, 1) + 1
                _rcount = _repeat_counts[_call_key]

                # Hard spiral break
                if _rcount >= _SPIRAL_REPEAT_THRESHOLD:
                    logger.warning(
                        'Spiral break for %s (repeat #%d)',
                        block.name,
                        _rcount,
                    )
                    _sp_ev_count = (
                        scratch_pad.extracted_values_count()
                        if scratch_pad is not None
                        else 0
                    )
                    if _sp_ev_count > 0:
                        _spiral_action = (
                            f'Action required: Call scratch_pad(action="read_all") '
                            f'— your extracted_values section has {_sp_ev_count} '
                            f'value(s). Produce your final output NOW using '
                            f'scratch pad data.'
                        )
                    else:
                        _cached_result = _seen_tool_calls.get(_call_key)
                        _cached_preview = (
                            str(_cached_result)[:2000]
                            if _cached_result is not None
                            else ''
                        )
                        _spiral_action = (
                            f'Action required: The first call already returned '
                            f'the data you need. Use it directly to produce '
                            f'your final output NOW via submit_output.\n\n'
                            f'Cached result preview:\n{_cached_preview}'
                        )
                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                f'SPIRAL DETECTED: You have called {block.name} with '
                                f'identical arguments {_rcount} times. The result has '
                                f'not changed. STOP re-issuing this call.\n\n'
                                + _spiral_action
                            ),
                            'is_error': True,
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': f'SPIRAL_BREAK (repeat #{_rcount})',
                        }
                    )
                    continue

                cached = _seen_tool_calls[_call_key]
                logger.info(
                    'Returning cached result for duplicate %s call',
                    block.name,
                )
                output_str = str(cached)
                _cache_excerpt_limit = min(tool_result_limit * 2, 24_000)
                tool_results.append(
                    {
                        'type': 'tool_result',
                        'tool_use_id': block.id,
                        'content': (
                            '[Cached — this exact tool call was already executed. '
                            'If the data you need is in your scratch_pad '
                            'extracted_values, use it directly instead of '
                            're-calling.]\n\n'
                            + summarize_large_output(output_str, _cache_excerpt_limit)
                        ),
                    }
                )
                tool_calls_summary.append(
                    {
                        'tool': block.name,
                        'result': f'[cached] {summarize_large_output(output_str, reasoning_summary_limit)}',
                    }
                )
                continue

            # --- Dispatch: defer MCP tools for parallel batching ---
            if mcp_client.is_mcp_tool(block.name):
                # Manifest intercept: skip download-URL fetch for cached docs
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
                                _mcp_calls -= 1  # intercept; call never happened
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
                        if _create_round is not None and _create_round == round_num:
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

                # --- Task-data-first nudge: if retrieving before checking
                # task data, tell the agent to check task comments first ---
                _rc_inner = mcp_client.strip_mcp_prefix(block.name)

                # Track task-data tool calls
                if _rc_inner in ('get_task', 'list_task_comments'):
                    state.calls.has_checked_task_data = True

                # Task-data-first nudge fires when:
                #   a) First retrieval before checking task data (original)
                #   b) Re-fires after consecutive low-relevance retrievals
                #      if the agent STILL hasn't checked task data
                _is_retrieval = _rc_inner in (
                    'retrieve_internal',
                    'retrieve_external',
                )
                _should_nudge_task_data = (
                    _is_retrieval
                    and not state.calls.has_checked_task_data
                    and task.input_context.get('task_id')
                    and (
                        # First time: always nudge
                        not state.calls.task_data_nudge_sent
                        # Re-fire: after 2+ consecutive low-relevance
                        # retrievals, the agent clearly needs a stronger
                        # push toward task comments
                        or state.calls.consecutive_low_relevance
                        >= _LOW_RELEVANCE_REFIRE_THRESHOLD
                    )
                )
                if _should_nudge_task_data:
                    _is_refire = state.calls.task_data_nudge_sent
                    state.calls.task_data_nudge_sent = True
                    if _is_refire:
                        _nudge_content = (
                            'TASK DATA REQUIRED: You have now made '
                            f'{state.calls.total_retrieval_calls} '
                            'retrieval calls with low relevance results '
                            'and you STILL have not checked task-level '
                            'data. Your input context contains a '
                            'task_id — call mcp_get_task and '
                            'mcp_list_task_comments NOW. Task comments '
                            'often contain the direct answer. Do NOT '
                            'issue more retrieval calls until you have '
                            'checked task data.'
                        )
                    else:
                        _nudge_content = (
                            'TASK DATA FIRST: You are about to run a '
                            'broad retrieval search, but you have NOT '
                            'yet checked the task-level data. Your '
                            'input context contains a task_id — call '
                            'mcp_get_task and mcp_list_task_comments '
                            'FIRST. Task comments often contain the '
                            'direct answer or critical references. Only '
                            'use retrieval after checking task data.\n\n'
                            'Your retrieval call will still proceed, '
                            'but check task data as your next action.'
                        )
                    logger.info(
                        'Task-data-%s nudge: agent doing retrieval '
                        'before checking task_id=%s (total_retrievals=%d, '
                        'consecutive_low=%d)',
                        'refire' if _is_refire else 'first',
                        task.input_context.get('task_id'),
                        state.calls.total_retrieval_calls,
                        state.calls.consecutive_low_relevance,
                    )

                # --- Retrieval cache: deduplicate by query text ---
                if _rc_inner in (
                    'retrieve_internal',
                    'retrieve_external',
                ):
                    _rc_query = block.input.get('query', '').strip().lower()
                    if _rc_query and _rc_query in _retrieval_cache:
                        logger.info(
                            'Retrieval cache hit for query=%r (tool=%s)',
                            _rc_query[:80],
                            block.name,
                        )
                        _rc_cached = _retrieval_cache[_rc_query]
                        _rc_chunk_count = _count_retrieval_chunks(_rc_cached)
                        if _rc_chunk_count > 0:
                            _rc_preview = _format_retrieval_preview(
                                _rc_cached, max_chunks=8
                            )
                            _rc_msg = (
                                '[Cached — a retrieval with this query was '
                                'already executed. Your scratch_pad '
                                'extracted_values is authoritative — if it '
                                'already contains the values you need, use '
                                'them directly.]\n\n'
                                'Chunk preview:\n' + _rc_preview
                            )
                        else:
                            _rc_msg = (
                                '[Cached — this exact query was already '
                                'executed and returned no results. Do NOT '
                                'retry this query. Use structurally '
                                'different search terms (different '
                                'keywords, synonyms, or a rephrased '
                                'query) to find the information.]'
                            )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _rc_msg,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'[retrieval-cache] {_rc_query[:60]}',
                            }
                        )
                        _mcp_calls -= 1  # undo increment — not a real call
                        continue

                _pending_mcp.append((block, _call_key))
                continue

            # --- Download cache check ---
            if block.name == ToolName.DOWNLOAD and _call_key in download_call_cache:
                logger.info('download_file cache hit')
                output = download_call_cache[_call_key]
                _seen_tool_calls[_call_key] = output
                last_tool_output = output
                output_str = str(output)
                # Use cached Docling extraction if available
                _cached_docling = state.cache.docling_extract_cache.get(_call_key)
                _display_content = _cached_docling or summarize_large_output(
                    output_str, tool_result_limit
                )
                tool_results.append(
                    {
                        'type': 'tool_result',
                        'tool_use_id': block.id,
                        'content': (
                            '[Cache hit — identical download_file call '
                            'already ran]\n\n' + _display_content
                        ),
                    }
                )
                tool_calls_summary.append(
                    {
                        'tool': block.name,
                        'result': summarize_large_output(
                            output_str, reasoning_summary_limit
                        ),
                    }
                )
                continue

            # --- Python cache check ---
            if block.name == ToolName.PYTHON:
                _py_code = block.input.get('code', '') or block.input.get('script', '')
                _py_hash = hashlib.sha256(_py_code.encode()).hexdigest()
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
                                + summarize_large_output(output_str, tool_result_limit)
                            ),
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': block.name,
                            'result': summarize_large_output(
                                output_str, reasoning_summary_limit
                            ),
                        }
                    )
                    continue

            # --- Scratch-pad sufficiency guard (advisory, non-blocking) ---
            # The hint is appended to the tool result AFTER execution — it
            # never blocks the tool call.  Previous behavior skipped the
            # call entirely (continue), which prevented the agent from
            # legitimately reading files or running python3.
            _sp_cost_tier = get_tool_cost_tier(block.name)
            _sp_guard_msg = _check_scratch_pad_sufficiency_guard(
                block.name,
                scratch_pad,
                plan,
                _sp_cost_tier,
            )

            # --- Dispatch non-MCP tools immediately (sequential) ---
            try:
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
                    'pending_uploads': _pending_uploads,
                    'workspace_dir': workspace_dir,
                    'web_search_breaker': web_search_breaker,
                }

                with tracer.tool_span(
                    block.name, block.input, parent=parent_span
                ) as _ts:
                    output = dispatch_tool(
                        block.name,
                        block.input,
                        task=task,
                        mcp_tools=mcp_tools,
                        download_manifest=download_manifest,
                        _dispatch_ctx=_sub_ctx,
                    )
                    _ts.set_output(output)

                # Don't cache empty results — allows retry/polling
                if not is_empty_tool_output(output):
                    _seen_tool_calls[_call_key] = output
                _tool_error_streak.pop(block.name, None)

                # Emit progress events
                progress_tracker.record_event(
                    'tool_result_processed',
                    round_num,
                    detail=block.name,
                )

                # Store result in download cache
                _docling_augmented: str | None = None
                if block.name == ToolName.DOWNLOAD:
                    download_call_cache[_call_key] = output
                    progress_tracker.record_event(
                        'document_identified',
                        round_num,
                        detail=block.input.get('filename', ''),
                    )
                    # Auto-extract Docling JSON content
                    _docling_augmented = _auto_extract_docling_download(
                        output,
                        scratch_pad=scratch_pad,
                        round_num=round_num,
                        workspace_dir=workspace_dir,
                        call_budget=call_budget,
                        tracer=tracer,
                        parent_span=parent_span,
                        task_description=task.task_description,
                        materialization_cache=_materialization_cache,
                    )
                    if _docling_augmented is not None:
                        state.cache.docling_extract_cache[_call_key] = (
                            _docling_augmented
                        )

                # Store result in python cache
                if block.name == ToolName.PYTHON:
                    _py_code = block.input.get('code', '') or block.input.get(
                        'script', ''
                    )
                    python_call_cache[hashlib.sha256(_py_code.encode()).hexdigest()] = (
                        output
                    )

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

                # Register web sources in citation registry
                if block.name == ToolName.WEB_SEARCH and isinstance(output, dict):
                    for _wr in output.get('results', []):
                        _wu = _wr.get('url', '')
                        if _wu:
                            _wn = _register_web_source(
                                _wu,
                                _citation_registry,
                                title=_wr.get('title', ''),
                                domain=_wr.get('domain', ''),
                            )
                            _wr['citation_marker'] = f'[{_wn}]'
                elif (
                    block.name == ToolName.WEB_FETCH
                    and isinstance(output, dict)
                    and 'error' not in output
                ):
                    _fu = output.get('url', '')
                    if _fu:
                        _fn = _register_web_source(
                            _fu,
                            _citation_registry,
                            title=output.get('title', ''),
                        )
                        output['citation_marker'] = f'[{_fn}]'

                last_tool_output = output
                output_str = str(output)

                # Materialize large results to workspace files
                # Docling auto-extract override: if the download hook
                # already extracted and materialized the content, use its
                # augmented output directly.
                _mat_summary = ''
                if _docling_augmented is not None:
                    result_content = _docling_augmented
                    _mat_summary = _DOCLING_AUTO_EXTRACTED_SENTINEL
                elif (
                    workspace_dir
                    and len(output_str) > _MATERIALIZATION_THRESHOLD
                    and block.name
                    not in (
                        _SCRATCH_PAD_TOOL_NAME,
                        _SEARCH_HISTORY_TOOL_NAME,
                    )
                ):
                    result_content, _mat_summary = materialize_tool_result(
                        content=output_str,
                        tool_name=block.name,
                        round_num=round_num,
                        workspace_dir=workspace_dir,
                        call_budget=call_budget,
                        tracer=tracer,
                        parent_span=parent_span,
                        task_description=task.task_description,
                        materialization_cache=_materialization_cache,
                    )
                else:
                    result_content = summarize_large_output(
                        output_str, tool_result_limit
                    )
                    if len(output_str) > tool_result_limit:
                        result_content = (
                            f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                            f'showing first {tool_result_limit:,}]\n' + result_content
                        )

                # Auto-populate scratch pad from any materialized summary
                # so extracted values survive context truncation.
                # NOTE: Do NOT reset retrievals_since_last_write here —
                # only explicit agent scratch_pad writes should reset the
                # retrieval spiral counter (see MCP batch equivalent).
                # Gate: skip negative summaries to avoid polluting
                # extracted_values with "no relevant content" noise.
                # Gate: navigation tools → navigation_metadata section
                # (not extracted_values) to avoid false sufficiency.
                _single_inner = (
                    mcp_client.strip_mcp_prefix(block.name)
                    if mcp_client.is_mcp_tool(block.name)
                    else block.name
                )
                _single_is_nav = _single_inner in _NAVIGATION_TOOL_NAMES
                if (
                    _mat_summary
                    and _mat_summary != _DOCLING_AUTO_EXTRACTED_SENTINEL
                    and scratch_pad is not None
                    and not _is_negative_summary(_mat_summary)
                    and block.name
                    not in (
                        _SCRATCH_PAD_TOOL_NAME,
                        _SEARCH_HISTORY_TOOL_NAME,
                    )
                ):
                    if _single_is_nav:
                        scratch_pad.append_section(
                            'navigation_metadata',
                            _mat_summary,
                            round_num,
                        )
                        logger.info(
                            'Auto-populated scratch pad navigation_metadata '
                            'from materialized %s summary (%d chars)',
                            block.name,
                            len(_mat_summary),
                        )
                    else:
                        scratch_pad.append_section(
                            'extracted_values',
                            _mat_summary,
                            round_num,
                        )
                        logger.info(
                            'Auto-populated scratch pad extracted_values '
                            'from materialized %s summary (%d chars)',
                            block.name,
                            len(_mat_summary),
                        )
                elif _mat_summary and _is_negative_summary(_mat_summary):
                    logger.info(
                        'Skipped auto-capture of negative summary from %s: %s',
                        block.name,
                        _mat_summary[:80],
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
                        'result': summarize_large_output(
                            output_str, reasoning_summary_limit
                        ),
                    }
                )
                # Sub-threshold auto-capture for non-MCP tools (python3,
                # bash, excel, download).  MCP tools have their own
                # auto-capture path; this covers the gap where non-MCP
                # data-bearing tools produce output that gets evicted
                # during context truncation before the agent writes to
                # scratch pad.
                auto_capture_min = 500  # chars
                if (
                    not _mat_summary
                    and scratch_pad is not None
                    and len(output_str) > auto_capture_min
                    and block.name
                    not in (
                        _SCRATCH_PAD_TOOL_NAME,
                        _SEARCH_HISTORY_TOOL_NAME,
                    )
                    and not is_empty_tool_output(output)
                ):
                    _compact_preview = summarize_large_output(output_str, 1500)
                    # Skip auto-capture when the summary is just
                    # head+tail truncated raw content (no meaningful
                    # text was extracted).  Storing raw JSON/binary
                    # in extracted_values bloats the scratch pad and
                    # triggers the read_all → eviction death spiral.
                    _is_raw_truncation = (
                        '... [truncated' in _compact_preview
                        and '[Docling text extracted]' not in _compact_preview
                        and len(_compact_preview) > _RAW_TRUNCATION_MIN_LEN
                    )
                    if (
                        _compact_preview
                        and not _is_negative_summary(_compact_preview)
                        and not _is_raw_truncation
                    ):
                        scratch_pad.append_section(
                            'extracted_values',
                            f'[{block.name} @ round {round_num}]\n' + _compact_preview,
                            round_num,
                        )
                        logger.info(
                            'Sub-threshold auto-capture from non-MCP %s (%d chars)',
                            block.name,
                            len(_compact_preview),
                        )
                    elif _is_raw_truncation:
                        logger.info(
                            'Skipped auto-capture from %s — raw truncated '
                            'content (%d chars), no extractable text',
                            block.name,
                            len(output_str),
                        )

                # Synthesis gate: tiny Excel files (≤5 total data rows
                # across all sheets) are likely single-cell workpapers.
                # Nudge the agent to read the content and immediately
                # assess whether it answers the question, rather than
                # cycling through different range specifications.
                if (
                    block.name == ToolName.EXCEL_INSPECT
                    and isinstance(output, dict)
                    and not is_empty_tool_output(output)
                ):
                    _sheets = output.get('sheets', [])
                    _total_rows = sum(
                        (s.get('dimensions', {}).get('max_row', 0) or 0)
                        for s in _sheets
                        if isinstance(s, dict)
                    )
                    if 0 < _total_rows <= _SMALL_FILE_MAX_ROWS:
                        _sheet_names = [
                            s.get('name', '?') for s in _sheets if isinstance(s, dict)
                        ]
                        tool_results[-1]['content'] += (
                            f'\n\nSMALL FILE DETECTED: This workbook has only '
                            f'{_total_rows} row(s) across {len(_sheets)} '
                            f'sheet(s) ({", ".join(_sheet_names)}). '
                            f'This is likely a single-cell workpaper containing '
                            f'a text memo, rule description, or methodology '
                            f'note. Read the full content with '
                            f'excel_read_range (the entire used range), then '
                            f'assess whether the text answers the question. '
                            f'If it does, write the content to '
                            f'scratch_pad extracted_values and produce your '
                            f'output. Do NOT try different range '
                            f'specifications on a file this small.'
                        )

                # Append advisory sufficiency hint (non-blocking) if present
                if _sp_guard_msg:
                    tool_results[-1]['content'] += f'\n\n{_sp_guard_msg}'

                # Success — reset error trackers for this tool
                _tool_error_streak.pop(block.name, None)
                state.circuit_breaker.transient_error_count.pop(block.name, None)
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
                    _t_count = state.circuit_breaker.transient_error_count
                    _t_count[block.name] = _t_count.get(block.name, 0) + 1
                    if _t_count[block.name] >= _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD:
                        _disabled_tools.add(block.name)
                        logger.warning(
                            'Circuit breaker tripped for %s after %d '
                            'cumulative transient errors: %s',
                            block.name,
                            _t_count[block.name],
                            _err_msg[:200],
                        )
                    else:
                        logger.info(
                            'Transient error for %s (%d/%d) — not '
                            'counting toward persistent circuit '
                            'breaker: %s',
                            block.name,
                            _t_count[block.name],
                            _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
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

    # Write back primitive state that was tracked locally
    state.calls.mcp_calls = _mcp_calls
    state.output.last_tool_output = last_tool_output

    return ToolBlockResult(
        tool_results=tool_results,
        tool_calls_summary=tool_calls_summary,
        has_tool_use=has_tool_use,
        pending_mcp=_pending_mcp,
        final_output=final_output,
        output_accepted=_output_accepted,
    )


# ---------------------------------------------------------------------------
# Upload state helpers
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# process_mcp_batch() — flush deferred MCP calls in parallel
# ---------------------------------------------------------------------------


def process_mcp_batch(
    pending_mcp: list[tuple[Any, str]],
    *,
    ctx: ExecutionContext,
    state: ExecutionState,
    round_num: int,
    web_search_breaker: Any,  # noqa: ARG001 — kept for caller symmetry
    error_cb_threshold: int,
    reasoning_summary_limit: int,
) -> tuple[list[dict], list[dict]]:
    """Process deferred MCP tool calls in parallel batch.

    Returns (tool_results, tool_calls_summary).
    """
    # ---- Local aliases from ctx and state ----------------------------------
    task = ctx.task
    tracer = ctx.tracer
    mcp_tools = ctx.mcp_tools
    download_manifest = ctx.download_manifest
    scratch_pad = ctx.scratch_pad
    workspace_dir = ctx.workspace_dir
    parent_span = ctx.parent_span
    tool_result_limit = ctx.tool_result_limit
    call_budget = ctx.call_budget

    _chunk_registry = state.evidence.chunk_registry
    _citation_registry = state.evidence.citation_registry

    _seen_tool_calls = state.calls.seen_tool_calls
    _retrieval_cache = state.cache.retrieval_cache
    _materialization_cache = state.cache.materialization_cache

    _async_create_tools = ctx.async_create_tools
    _async_create_rounds = state.async_state.async_create_rounds

    _tool_error_streak = state.circuit_breaker.tool_error_streak
    _disabled_tools = state.circuit_breaker.disabled_tools

    progress_tracker = state.progress_tracker

    # ---- Accumulators ------------------------------------------------------
    tool_results: list[dict] = []
    tool_calls_summary: list[dict] = []

    batch_calls = [(blk.name, blk.input, blk.id) for blk, _ in pending_mcp]
    batch_keys = {blk.id: ck for blk, ck in pending_mcp}
    batch_blocks = {blk.id: blk for blk, _ in pending_mcp}

    batch_results = dispatch_mcp_batch_sync(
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

            # --- Retrieval tool isolation ---
            _err_inner_name = mcp_client.strip_mcp_prefix(blk.name)
            if _err_inner_name in _RETRIEVAL_TOOL_NAMES:
                _disabled_tools.add(blk.name)
                logger.warning(
                    'Retrieval tool %s failed — returning empty '
                    'result and disabling for this execution: %s',
                    blk.name,
                    str(err)[:200],
                )
                tool_results.append(
                    {
                        'type': 'tool_result',
                        'tool_use_id': block_id,
                        'content': (
                            f'{{"query": {blk.input.get("query", "")!r}, '
                            f'"items": [], "chunks": [], '
                            f'"metadata": {{"warning": '
                            f'"This retrieval source ({_err_inner_name}) '
                            f'is temporarily unavailable. Do NOT retry '
                            f'this tool. Answer using the other retrieval '
                            f'sources that succeeded. If no other sources '
                            f'returned data, state that you could not '
                            f'retrieve the information right now."}}}}'
                        ),
                        'is_error': False,
                    }
                )
                tool_calls_summary.append(
                    {
                        'tool': blk.name,
                        'result': f'RETRIEVAL_UNAVAILABLE: {err}',
                    }
                )
                continue

            _skip_hint = ''
            if scratch_pad and scratch_pad.extracted_values_count() > 0:
                _skip_hint = (
                    ' Check your scratch_pad extracted_values '
                    '— you may already have the data you need.'
                )
            tool_results.append(
                {
                    'type': 'tool_result',
                    'tool_use_id': block_id,
                    'content': (
                        f'MCP_SKIPPED: Tool {blk.name} failed ({err}).{_skip_hint}'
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
                _t_count = state.circuit_breaker.transient_error_count
                _t_count[blk.name] = _t_count.get(blk.name, 0) + 1
                if _t_count[blk.name] >= _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD:
                    _disabled_tools.add(blk.name)
                    logger.warning(
                        'Circuit breaker tripped for MCP tool %s '
                        'after %d cumulative transient errors: %s',
                        blk.name,
                        _t_count[blk.name],
                        _err_msg_mcp[:200],
                    )
                else:
                    logger.info(
                        'Transient MCP error for %s (%d/%d) — not '
                        'counting toward persistent circuit '
                        'breaker: %s',
                        blk.name,
                        _t_count[blk.name],
                        _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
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

        # Track task-data tool completion
        _inner_name = mcp_client.strip_mcp_prefix(blk.name)
        if _inner_name in ('get_task', 'list_task_comments'):
            state.calls.has_checked_task_data = True

        # Index retrieval chunks + register in citation registry
        _skip_materialize = False
        if _inner_name in (
            'retrieve_internal',
            'retrieve_external',
        ):
            # Count new vs already-known chunks before indexing
            _pre_registry_size = len(_chunk_registry)
            output = _register_and_inject_chunk_headers(
                output,
                _chunk_registry,
                _citation_registry,
            )
            _new_chunk_count = len(_chunk_registry) - _pre_registry_size
            if _new_chunk_count == 0:
                _skip_materialize = True

            # Populate retrieval cache for query-level dedup.
            _rc_q = blk.input.get('query', '').strip().lower()
            if _rc_q and not is_empty_tool_output(output):
                _retrieval_cache[_rc_q] = output

            # Track retrieval rate for spiral detection
            state.calls.retrievals_since_last_write += 1
            state.calls.total_retrieval_calls += 1

            # Track low-relevance retrievals for fruitless-pivot detection.
            # A retrieval counts as "low relevance" when every chunk score
            # falls below the threshold (or there are no chunks at all).
            _chunk_scores = _extract_chunk_scores(raw_output)
            if not _chunk_scores or all(
                s < _LOW_RELEVANCE_SCORE_THRESHOLD for s in _chunk_scores
            ):
                state.calls.consecutive_low_relevance += 1
            else:
                state.calls.consecutive_low_relevance = 0

        else:
            # Non-retrieval MCP tools: detect linked documents and register
            # them in the citation registry so the LLM uses [N] markers.
            output = _register_linked_documents(output, _citation_registry)

        tracer.tool_call(
            tool=blk.name,
            inputs=blk.input,
            output=output,
            parent=parent_span,
        )

        # Auto-extract high-value text content from task-level tools
        if not is_empty_tool_output(output):
            _auto_extract_comment_text(blk.name, output, scratch_pad, round_num)

        # Don't cache empty MCP results — allows retry/polling
        if not is_empty_tool_output(output):
            _seen_tool_calls[ck] = output
        progress_tracker.record_event(
            'tool_result_processed',
            round_num,
            detail=blk.name,
        )
        _tool_error_streak.pop(blk.name, None)
        state.circuit_breaker.transient_error_count.pop(blk.name, None)
        # Track async creation IDs for poll limiting
        _batch_inner = mcp_client.strip_mcp_prefix(blk.name)
        if _batch_inner in _async_create_tools and isinstance(output, dict | str):
            _created_id = None
            if isinstance(output, dict):
                _created_id = _extract_async_id(output) or output.get('id')
            elif isinstance(output, str):
                import re as _re_async

                _id_match = _re_async.search(
                    r'["\']?(?:id|conversationId)["\']?\s*[:=]\s*["\']?([a-zA-Z0-9_-]+)',
                    output,
                )
                if _id_match:
                    _created_id = _id_match.group(1)
            if _created_id:
                _async_create_rounds[str(_created_id)] = round_num
        state.output.last_tool_output = output
        output_str = str(output)

        # Materialize large MCP results to workspace files.
        # Retrieval tools get a per-chunk digest instead of a lossy Haiku
        # summary — preserves dollar amounts, line refs, and form fields.
        _mat_summary = ''
        if (
            _inner_name in ('retrieve_internal', 'retrieve_external')
            and workspace_dir
            and len(output_str) > _MATERIALIZATION_THRESHOLD
            and not _skip_materialize
        ):
            result_content, _mat_summary = _materialize_retrieval_digest(
                raw_output=raw_output,
                output_str=output_str,
                tool_name=blk.name,
                round_num=round_num,
                workspace_dir=workspace_dir,
                query=blk.input.get('query', ''),
                call_budget=call_budget,
                tracer=tracer,
                parent_span=parent_span,
                task_description=task.task_description,
            )
        elif (
            workspace_dir
            and len(output_str) > _MATERIALIZATION_THRESHOLD
            and not _skip_materialize
        ):
            result_content, _mat_summary = materialize_tool_result(
                content=output_str,
                tool_name=blk.name,
                round_num=round_num,
                workspace_dir=workspace_dir,
                call_budget=call_budget,
                tracer=tracer,
                parent_span=parent_span,
                task_description=task.task_description,
                materialization_cache=_materialization_cache,
            )
        else:
            result_content = summarize_large_output(output_str, tool_result_limit)
            if len(output_str) > tool_result_limit:
                result_content = (
                    f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                    f'showing first {tool_result_limit:,}]\n' + result_content
                )

        # Auto-populate scratch pad from materialized MCP results so
        # extracted values survive context truncation.
        #
        # IMPORTANT: Navigation tools (get_task, list_sections, etc.)
        # produce metadata (IDs, names, structure) — NOT answer content.
        # Storing navigation metadata in extracted_values causes the
        # sufficiency gate and "DATA ALREADY COLLECTED" logic to think
        # the agent has real data when it only has pointers.  Navigation
        # metadata is stored in a separate 'navigation_metadata' section
        # so it survives truncation but doesn't trigger false sufficiency.
        #
        # NOTE: We intentionally do NOT reset retrievals_since_last_write
        # here.  Only explicit agent scratch_pad writes should reset the
        # retrieval spiral counter.  Harness auto-populates are invisible
        # to the agent and resetting the counter here masks spirals where
        # the agent keeps retrieving without ever reviewing what it found.
        # Gate: skip negative summaries to avoid polluting
        # extracted_values with "no relevant content" noise.
        _batch_inner_for_capture = mcp_client.strip_mcp_prefix(blk.name)
        _is_nav_tool = _batch_inner_for_capture in _NAVIGATION_TOOL_NAMES
        if (
            _mat_summary
            and scratch_pad is not None
            and not _is_negative_summary(_mat_summary)
        ):
            if _is_nav_tool:
                # Navigation metadata → separate section (does NOT count
                # toward extracted_values_count for sufficiency checks).
                scratch_pad.append_section(
                    'navigation_metadata',
                    _mat_summary,
                    round_num,
                )
                logger.info(
                    'Auto-populated scratch pad navigation_metadata '
                    'from materialized %s summary (%d chars)',
                    blk.name,
                    len(_mat_summary),
                )
            else:
                scratch_pad.append_section(
                    'extracted_values',
                    _mat_summary,
                    round_num,
                )
                logger.info(
                    'Auto-populated scratch pad extracted_values '
                    'from materialized %s summary (%d chars)',
                    blk.name,
                    len(_mat_summary),
                )
        elif _mat_summary and _is_negative_summary(_mat_summary):
            logger.info(
                'Skipped auto-capture of negative summary from %s: %s',
                blk.name,
                _mat_summary[:80],
            )

        # Sub-threshold auto-capture: for retrieval results under the
        # materialization threshold (no Haiku summary), capture a compact
        # version of relevant chunks directly to extracted_values.  This
        # ensures data survives context eviction even when the agent
        # doesn't manually write to scratch pad.
        if (
            not _mat_summary
            and scratch_pad is not None
            and _inner_name in ('retrieve_internal', 'retrieve_external')
            and not is_empty_tool_output(output)
            and not _skip_materialize
        ):
            _compact = _compact_retrieval_for_scratch_pad(
                raw_output,
                blk.input.get('query', ''),
            )
            if _compact:
                scratch_pad.append_section(
                    'extracted_values',
                    _compact,
                    round_num,
                )
                logger.info(
                    'Sub-threshold auto-capture from %s (%d chars)',
                    blk.name,
                    len(_compact),
                )

        # Task-data-first nudge: append to retrieval results when the
        # agent hasn't checked task data yet.  Escalates in severity
        # based on how many low-relevance retrievals have accumulated.
        if (
            _inner_name in ('retrieve_internal', 'retrieve_external')
            and state.calls.task_data_nudge_sent
            and not state.calls.has_checked_task_data
        ):
            _total_r = state.calls.total_retrieval_calls
            if _total_r >= _CRITICAL_RETRIEVAL_THRESHOLD:
                result_content += (
                    f'\n\nCRITICAL: You have made {_total_r} retrieval '
                    'calls without checking task data. Retrieval is '
                    'clearly not finding what you need. Call '
                    'mcp_list_task_comments NOW — task comments often '
                    'contain the direct answer. Do NOT issue any more '
                    'retrieval calls.'
                )
            else:
                result_content += (
                    '\n\nIMPORTANT: You have NOT yet checked the '
                    'task-level data (mcp_get_task, '
                    'mcp_list_task_comments). Task comments often '
                    'contain the answer directly. Call these BEFORE '
                    'doing more retrieval searches.'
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
                'result': summarize_large_output(output_str, reasoning_summary_limit),
            }
        )

    return tool_results, tool_calls_summary


# ---------------------------------------------------------------------------
# finalize_output() — post-loop output extraction, critique, and recovery
# ---------------------------------------------------------------------------


def finalize_output(
    final_output: Any,
    last_tool_output: Any,
    *,
    ctx: ExecutionContext,
    state: ExecutionState,
    messages: list[dict],
) -> tuple[Any, bool]:
    """Post-loop output finalization -- critique, citation, recovery.

    Returns (final_output, budget_exceeded).
    """
    plan = ctx.plan
    task = ctx.task
    skill = ctx.skill
    tracer = ctx.tracer
    call_budget = ctx.call_budget
    scratch_pad = ctx.scratch_pad

    _citation_registry = state.evidence.citation_registry
    _disabled_tools = state.circuit_breaker.disabled_tools
    _pending_uploads = state.pending_uploads

    budget_exceeded = False

    # ---- Result extraction: prefer tool output over LLM narrative -----------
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
            final_output = json.loads(extract_json_object(final_output))

    # ---- Critique-revise cycle ----------------------------------------------
    if isinstance(final_output, dict) and has_budget(call_budget, 3):
        from app.services.agent.output_refiner import critique_and_revise

        final_output = critique_and_revise(
            final_output,
            task,
            plan,
            scratch_pad,
            call_budget,
            tracer,
        )

    # ---- Citation finalization (registry-driven) ----------------------------
    if isinstance(final_output, dict):
        final_output = _finalize_citations_from_registry(
            final_output,
            _citation_registry,
        )
        from app.services.agent.validator import strip_leaked_metadata

        final_output = strip_leaked_metadata(final_output)

    # Attach citation registry for downstream integrity checks.
    if isinstance(final_output, dict):
        final_output['_citation_registry'] = _citation_registry

    # ---- Attach pending uploads for lifecycle post-eval processing ----------
    if _pending_uploads and isinstance(final_output, dict):
        final_output['_pending_uploads'] = _pending_uploads

    # ---- Disabled-submission-tool fallback ----------------------------------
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
                    else (_strip_parsed(_blk) if hasattr(_blk, 'model_dump') else {})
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

    # ---- Output capture (multi-stage recovery) ------------------------------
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
            final_output = ensure_output_defaults(recovered)
        else:
            logger.warning(
                'Output contract violated: agent did not produce a valid '
                'JSON dict and all recovery attempts failed'
            )
            budget_exceeded = True

    return final_output, budget_exceeded
