from __future__ import annotations

import json
import logging
import os
import re
import threading
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Chunk ID extraction — RAG citations use [ID: <hex>] format
_CHUNK_ID_RE = re.compile(r'\[ID:\s*([a-f0-9]{16,})\]')

MCP_SERVER_URL = os.getenv('MCP_SERVER_URL')


class MCPClientError(RuntimeError):
    """Raised when the MCP server returns an error or is unreachable."""


# JSON-RPC 2.0 transport with lazy session initialisation

_lock = threading.Lock()
_initialized_tokens: set[str] = set()
_session_ids: dict[str, str] = {}  # token → Mcp-Session-Id (if server provides one)
_request_counter = 0


def _next_id() -> int:
    global _request_counter  # noqa: PLW0603
    _request_counter += 1
    return _request_counter


def _parse_sse_json(body: str) -> dict:
    """Extract the first JSON-RPC message from an SSE stream body."""
    for line in body.splitlines():
        if line.startswith('data:'):
            payload = line[len('data:') :].strip()
            if payload:
                return json.loads(payload)
    msg = 'No data event found in SSE response'
    raise MCPClientError(msg)


_MAX_RETRIES = 2
_RETRY_BACKOFF = 1.0  # seconds


_SERVER_ERROR_THRESHOLD = 500


def _rpc(method: str, params: dict, token: str) -> Any:
    """Send a JSON-RPC 2.0 request to the MCP server and return the result.

    Retries transient HTTP failures (timeouts, 5xx) up to ``_MAX_RETRIES``
    times with exponential backoff.
    """
    url = (MCP_SERVER_URL or '').rstrip('/') + '/'
    headers: dict[str, str] = {
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
    }
    session_id = _session_ids.get(token)
    if session_id:
        headers['Mcp-Session-Id'] = session_id

    payload = {
        'jsonrpc': '2.0',
        'id': _next_id(),
        'method': method,
        'params': params,
    }

    last_exc: Exception | None = None
    for attempt in range(_MAX_RETRIES + 1):
        try:
            resp = httpx.post(url, json=payload, headers=headers, timeout=30)
            resp.raise_for_status()
            break
        except (httpx.TimeoutException, httpx.HTTPStatusError) as exc:
            last_exc = exc
            # Only retry on timeouts or 5xx server errors
            is_server_error = (
                isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code >= _SERVER_ERROR_THRESHOLD
            )
            if (
                isinstance(exc, httpx.TimeoutException) or is_server_error
            ) and attempt < _MAX_RETRIES:
                import time

                delay = _RETRY_BACKOFF * (2**attempt)
                logger.warning(
                    'MCP %r attempt %d failed (%s) — retrying in %.1fs',
                    method,
                    attempt + 1,
                    exc,
                    delay,
                )
                time.sleep(delay)
                continue
            msg = f'MCP {method!r} request failed: {exc}'
            raise MCPClientError(msg) from exc
        except httpx.HTTPError as exc:
            msg = f'MCP {method!r} request failed: {exc}'
            raise MCPClientError(msg) from exc
    else:
        msg = f'MCP {method!r} request failed after {_MAX_RETRIES + 1} attempts: {last_exc}'
        raise MCPClientError(msg) from last_exc

    # Capture session ID if the server provides one
    new_session_id = resp.headers.get('mcp-session-id')
    if new_session_id:
        _session_ids[token] = new_session_id

    body = resp.text
    if not body.strip():
        msg = f'MCP {method!r} returned empty response body'
        raise MCPClientError(msg)

    content_type = resp.headers.get('content-type', '')
    data = _parse_sse_json(body) if 'text/event-stream' in content_type else resp.json()

    if 'error' in data:
        err = data['error']
        msg = f'MCP {method!r} error code={err.get("code")}: {err.get("message")}'
        raise MCPClientError(msg)

    return data.get('result')


def _ensure_initialized(token: str) -> None:
    """Lazily initialise the MCP session for *token* (thread-safe)."""
    if token in _initialized_tokens:
        return
    with _lock:
        if token in _initialized_tokens:
            return
        result = _rpc(
            'initialize',
            {
                'protocolVersion': '2025-03-26',
                'capabilities': {},
                'clientInfo': {'name': 'wavv-agent', 'version': '1.0.0'},
            },
            token,
        )
        _initialized_tokens.add(token)
        logger.info('MCP session initialised: %s', result)


# Public API — each function requires a bearer *token*


def list_tools(token: str) -> list[dict]:
    """
    Fetch the list of tools the MCP server exposes.
    Returns a list of tool schema dicts (name, description, inputSchema).
    """
    _ensure_initialized(token)
    result = _rpc('tools/list', {}, token)
    return result.get('tools', [])


def list_resources(token: str) -> list[dict]:
    """
    Fetch the list of resources the MCP server exposes.
    Returns a list of resource dicts (uri, name, description, mimeType).
    """
    _ensure_initialized(token)
    result = _rpc('resources/list', {}, token)
    return result.get('resources', [])


def read_resource(uri: str, *, token: str) -> dict:
    """
    Read a single resource by *uri* from the MCP server.
    Returns a dict with 'contents' (list of content parts).
    """
    _ensure_initialized(token)
    result = _rpc('resources/read', {'uri': uri}, token)
    if isinstance(result, dict) and result.get('isError'):
        msg = f'MCP resource read {uri!r} returned an error: {result.get("content")}'
        raise MCPClientError(msg)
    return result


def _validate_inputs(tool_name: str, inputs: dict[str, Any]) -> str | None:
    """Pre-flight validation for known problematic tool contracts.

    Returns an error message string if validation fails, or ``None`` if OK.
    """
    # submit_agent_task_response requires both agent_task_id and output (as object)
    if tool_name == 'submit_agent_task_response':
        missing: list[str] = []
        if not inputs.get('agent_task_id'):
            missing.append('agent_task_id')
        if 'output' not in inputs:
            missing.append('output')
        if missing:
            return (
                f'Missing required field(s): {", ".join(missing)}. '
                f'Both agent_task_id (string) and output (JSON object) are required.'
            )
        output_val = inputs.get('output')
        if isinstance(output_val, str):
            return (
                'The "output" field must be a parsed JSON object (dict), '
                'not a string. You passed a string value. Remove any JSON.stringify / '
                'json.dumps wrapping and pass the object directly.'
            )
    return None


def _format_error_result(
    tool_name: str,
    inputs: dict[str, Any],
    error_detail: str,
) -> dict[str, Any]:
    """Build a structured error dict that gives the agent actionable feedback."""
    provided = ', '.join(f'{k}={v!r}' for k, v in inputs.items()) or '(none)'
    return {
        'error': error_detail,
        'tool': tool_name,
        'parameters_sent': provided,
        'hint': (
            'Check that all required fields are present and have the correct types. '
            'Common issues: passing a JSON string instead of an object, '
            'missing a required ID field, or using the wrong ID value.'
        ),
    }


def call_tool(tool_name: str, inputs: dict[str, Any], *, token: str) -> Any:
    """
    Invoke *tool_name* on the MCP server with *inputs*.
    Returns the tool's output (JSON-decoded).

    When the server returns an error or empty content, a structured error
    dict is returned (not raised) so the agent gets actionable feedback
    and can self-correct.  Transport-level failures (HTTP errors, empty
    body, malformed JSON) still raise :class:`MCPClientError`.
    """
    # Pre-flight validation for known tool contracts
    validation_error = _validate_inputs(tool_name, inputs)
    if validation_error:
        logger.warning(
            'MCP tool %r input validation failed: %s', tool_name, validation_error
        )
        return _format_error_result(tool_name, inputs, validation_error)

    _ensure_initialized(token)
    result = _rpc('tools/call', {'name': tool_name, 'arguments': inputs}, token)

    # Tool-level errors: return structured feedback instead of raising
    if isinstance(result, dict) and result.get('isError'):
        raw_content = result.get('content', '')
        # Extract text from MCP content format
        error_text = _content_to_text(raw_content) if raw_content else 'Unknown error'
        logger.warning('MCP tool %r returned isError=true: %s', tool_name, error_text)
        return _format_error_result(tool_name, inputs, error_text)

    content = result.get('content') if isinstance(result, dict) else result

    # Detect empty / null responses and return structured diagnostic
    if content is None or content in ([], ''):
        provided = ', '.join(f'{k}={v!r}' for k, v in inputs.items()) or '(none)'
        logger.warning(
            'MCP tool %r returned empty content. Inputs: %s', tool_name, provided
        )
        return _format_error_result(
            tool_name,
            inputs,
            f'{tool_name} returned empty output. '
            f'This usually means the call parameters were invalid or incomplete.',
        )

    return content


MCP_TOOL_PREFIX = 'mcp_'


def is_mcp_tool(tool_name: str) -> bool:
    """Return True if *tool_name* is a namespace-prefixed MCP tool."""
    return tool_name.startswith(MCP_TOOL_PREFIX)


def strip_mcp_prefix(tool_name: str) -> str:
    """Strip the ``mcp_`` namespace prefix to get the original MCP tool name."""
    return tool_name[len(MCP_TOOL_PREFIX) :]


def mcp_tools_to_anthropic_schemas(mcp_tools: list[dict]) -> list[dict]:
    """Convert MCP tool definitions into Anthropic tool-use schemas.

    Each tool gets an ``mcp_`` prefix to avoid collisions with local tools.
    The MCP ``inputSchema`` is mapped to Anthropic's ``input_schema``.
    """
    schemas: list[dict] = []
    for t in mcp_tools:
        name = t.get('name', '')
        if not name:
            continue
        input_schema = t.get('inputSchema', t.get('input_schema', {}))
        # Ensure the schema has at minimum a valid type
        if not input_schema.get('type'):
            input_schema = {'type': 'object', 'properties': {}, **input_schema}
        schemas.append(
            {
                'name': f'{MCP_TOOL_PREFIX}{name}',
                'description': t.get('description', ''),
                'input_schema': input_schema,
            }
        )
    return schemas


# Content utility


def _content_to_text(content: Any) -> str:
    """Flatten MCP content (list of parts, dict, or str) into plain text."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict):
                parts.append(item.get('text', '') or '')
            elif isinstance(item, str):
                parts.append(item)
        return ' '.join(parts)
    if isinstance(content, dict):
        return json.dumps(content)
    return str(content)


def extract_chunk_ids(content: Any) -> list[str]:
    """Extract unique chunk IDs from MCP response content.

    Chat/RAG responses contain citations in ``[ID: <hex>]`` format.
    Returns de-duplicated chunk IDs in order of first appearance.
    """
    text = _content_to_text(content)
    seen: set[str] = set()
    ids: list[str] = []
    for m in _CHUNK_ID_RE.finditer(text):
        cid = m.group(1)
        if cid not in seen:
            seen.add(cid)
            ids.append(cid)
    return ids
