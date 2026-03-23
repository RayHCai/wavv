from __future__ import annotations

import logging
from typing import Any

from agent_runtime.observability import AgentTracer
from agent_runtime.tools import mcp_client
from shared.types import ContextManifestEntry, TaskRequest

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Deterministic tool dispatch — keyword-based matching from MCP catalog
# ---------------------------------------------------------------------------

_DOC_TOOL_KEYWORDS = ('ocr', 'read_document', 'document_ocr', 'get_document')
_TASK_TOOL_KEYWORDS = ('get_task', 'retrieve_task', 'task_detail')
_PROJECT_TOOL_KEYWORDS = ('get_project', 'project_detail', 'retrieve_project')
_PROJECT_TASKS_KEYWORDS = ('project_tasks', 'list_tasks', 'tasks_for_project')


def _find_tool_by_keywords(
    mcp_tools: list[dict],
    keywords: tuple[str, ...],
) -> dict | None:
    """Find the first MCP tool whose name or description contains any keyword."""
    for tool in mcp_tools:
        name = (tool.get('name') or '').lower()
        desc = (tool.get('description') or '').lower()
        for kw in keywords:
            if kw in name or kw in desc:
                return tool
    return None


def _find_id_param(tool: dict) -> str:
    """Find the most likely ID parameter from a tool's input schema."""
    schema = tool.get('inputSchema', tool.get('input_schema', {}))
    required = schema.get('required', [])
    props = schema.get('properties', {})

    # Prefer a required string param with 'id' in the name
    for param in required:
        param_def = props.get(param, {})
        if param_def.get('type') == 'string' and 'id' in param.lower():
            return param

    # Fallback: first required string param
    for param in required:
        param_def = props.get(param, {})
        if param_def.get('type') == 'string':
            return param

    # Last resort: first required param, or literal 'id'
    return required[0] if required else 'id'


def _build_deterministic_calls(
    context_ids: dict[str, list[str]],
    mcp_tools: list[dict],
) -> list[dict[str, Any]]:
    """
    Map resource ID types to MCP tool calls using keyword scanning.

    Rules:
      - document_ids  → OCR / document-reading tool
      - task_ids       → task retrieval tool
      - project_ids    → project fetch + project-tasks fetch
    """
    calls: list[dict[str, Any]] = []

    doc_tool = _find_tool_by_keywords(mcp_tools, _DOC_TOOL_KEYWORDS)
    task_tool = _find_tool_by_keywords(mcp_tools, _TASK_TOOL_KEYWORDS)
    project_tool = _find_tool_by_keywords(mcp_tools, _PROJECT_TOOL_KEYWORDS)
    project_tasks_tool = _find_tool_by_keywords(mcp_tools, _PROJECT_TASKS_KEYWORDS)

    for doc_id in context_ids.get('document_ids', []):
        if doc_tool:
            param = _find_id_param(doc_tool)
            calls.append(
                {
                    'tool_name': doc_tool['name'],
                    'inputs': {param: doc_id},
                    'resource_type': 'document',
                    'resource_id': doc_id,
                }
            )
        else:
            logger.warning('No OCR/document tool found for document_id %s', doc_id)

    for task_id in context_ids.get('task_ids', []):
        if task_tool:
            param = _find_id_param(task_tool)
            calls.append(
                {
                    'tool_name': task_tool['name'],
                    'inputs': {param: task_id},
                    'resource_type': 'task',
                    'resource_id': task_id,
                }
            )
        else:
            logger.warning('No task retrieval tool found for task_id %s', task_id)

    for project_id in context_ids.get('project_ids', []):
        if project_tool:
            param = _find_id_param(project_tool)
            calls.append(
                {
                    'tool_name': project_tool['name'],
                    'inputs': {param: project_id},
                    'resource_type': 'project',
                    'resource_id': project_id,
                }
            )
        if project_tasks_tool:
            param = _find_id_param(project_tasks_tool)
            calls.append(
                {
                    'tool_name': project_tasks_tool['name'],
                    'inputs': {param: project_id},
                    'resource_type': 'project_tasks',
                    'resource_id': project_id,
                }
            )
        if not project_tool and not project_tasks_tool:
            logger.warning('No project tools found for project_id %s', project_id)

    return calls


# ---------------------------------------------------------------------------
# Download URL extraction
# ---------------------------------------------------------------------------

_DOWNLOAD_URL_KEYS = {'download_url', 'downloadUrl', 'presigned_url', 'file_url', 'url'}


def _extract_download_url(data: Any) -> str | None:
    """Recursively search an MCP response for a download URL."""
    if isinstance(data, dict):
        for key in _DOWNLOAD_URL_KEYS:
            val = data.get(key)
            if isinstance(val, str) and val.startswith('http'):
                return val
        for val in data.values():
            found = _extract_download_url(val)
            if found:
                return found
    elif isinstance(data, list):
        for item in data:
            found = _extract_download_url(item)
            if found:
                return found
    return None


# ---------------------------------------------------------------------------
# MCP execution
# ---------------------------------------------------------------------------


def _execute_calls(
    calls: list[dict[str, Any]],
    token: str,
    tracer: AgentTracer,
    parent: Any,
) -> tuple[list[dict[str, Any]], list[ContextManifestEntry]]:
    """Execute the MCP tool calls and collect results + manifest."""
    results: list[dict[str, Any]] = []
    manifest: list[ContextManifestEntry] = []

    for call in calls:
        tool_name = call['tool_name']
        inputs = call['inputs']
        resource_type = call.get('resource_type', 'unknown')
        resource_id = call.get('resource_id', '')

        try:
            with tracer.tool_span(f'mcp:{tool_name}', inputs, parent=parent) as ts:
                data = mcp_client.call_tool(tool_name, inputs, token=token)
                ts.set_output(data)
            results.append(
                {
                    'type': resource_type,
                    'resource_id': resource_id,
                    'tool': tool_name,
                    'content': data,
                }
            )
            content_length = len(str(data)) if data else 0
            dl_url = _extract_download_url(data)
            manifest.append(
                ContextManifestEntry(
                    resource_id=resource_id,
                    resource_type=resource_type,
                    status='ok',
                    content_length=content_length,
                    download_url=dl_url,
                    downloadable=dl_url is not None,
                )
            )
        except Exception as exc:
            logger.warning('MCP tool %s(%s) failed: %s', tool_name, inputs, exc)
            tracer.tool_call(
                tool=f'mcp:{tool_name}',
                inputs=inputs,
                output=None,
                error=str(exc),
                parent=parent,
            )
            manifest.append(
                ContextManifestEntry(
                    resource_id=resource_id,
                    resource_type=resource_type,
                    status='error',
                    error=str(exc),
                )
            )

    return results, manifest


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def fetch_context(
    task: TaskRequest,
    tracer: AgentTracer,
) -> tuple[list[dict[str, Any]], list[ContextManifestEntry]]:
    """
    Resolve resource IDs in ``task.input_context`` into concrete data via MCP.

    Uses deterministic dispatch (keyword matching) instead of an LLM call
    to map resource types to the correct MCP tools.

    Returns a tuple of (documents, manifest).
    """
    ctx = task.input_context
    context_ids: dict[str, list[str]] = {}
    for key in ('document_ids', 'task_ids', 'project_ids'):
        ids = ctx.get(key, [])
        if ids:
            context_ids[key] = ids

    if not context_ids:
        logger.info(
            'Task %s | no resource IDs in input_context — skipping context fetch',
            task.task_id,
        )
        return [], []

    # 1. Discover MCP tools
    try:
        mcp_tools = mcp_client.list_tools(task.auth_token)
    except Exception as exc:
        logger.warning(
            'Task %s | MCP tools/list failed — skipping context fetch: %s',
            task.task_id,
            exc,
        )
        return [], []

    if not mcp_tools:
        logger.warning(
            'Task %s | no MCP tools discovered — cannot fetch context', task.task_id
        )
        return [], []

    with tracer.span('context-fetch') as span:
        # 2. Deterministic tool resolution (no LLM call)
        calls = _build_deterministic_calls(context_ids, mcp_tools)
        logger.info(
            'Task %s | deterministic dispatch resolved %d MCP calls for context',
            task.task_id,
            len(calls),
        )

        # 3. Execute the calls
        documents, manifest = _execute_calls(calls, task.auth_token, tracer, span)

    total_ids = sum(len(ids) for ids in context_ids.values())
    logger.info(
        'Task %s | fetched %d context resources from %d IDs (%d failed)',
        task.task_id,
        len(documents),
        total_ids,
        sum(1 for m in manifest if m.status == 'error'),
    )
    return documents, manifest


def format_context_manifest(manifest: list[ContextManifestEntry]) -> str:
    """Render the context manifest into a human-readable text block for the planner."""
    if not manifest:
        return ''
    lines = ['Context resolution results:']
    for entry in manifest:
        if entry.status == 'ok':
            suffix = ''
            if entry.downloadable:
                suffix = ' | DOWNLOADABLE — use download_file, skip RAG discovery'
            lines.append(
                f'- {entry.resource_id} ({entry.resource_type}): '
                f'\u2713 retrieved ({entry.content_length} chars){suffix}'
            )
        else:
            lines.append(
                f'- {entry.resource_id} ({entry.resource_type}): '
                f'\u2717 FAILED \u2014 {entry.error}'
            )
    lines.append(
        '\nPlan accordingly. If critical documents are missing, include steps '
        'to search for alternatives and flag in missing_documents.'
    )
    return '\n'.join(lines)
