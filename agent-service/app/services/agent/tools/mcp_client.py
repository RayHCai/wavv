from __future__ import annotations

import itertools
import json
import logging
import os
import threading
import time
from collections.abc import Iterator
from typing import Any

import httpx

logger = logging.getLogger(__name__)

MCP_SERVER_URL = os.getenv('MCP_SERVER_URL')


class MCPClientError(RuntimeError):
    """Raised when the MCP server returns an error or is unreachable."""


# JSON-RPC 2.0 transport with lazy session initialisation

_lock = threading.Lock()
# Keyed by (task_id, token) to isolate MCP sessions per agent run.
# list_tools uses task_id="" since tool schemas are global.
_initialized_tokens: dict[
    tuple[str, str], float
] = {}  # (task_id, token) → monotonic ts
_session_ids: dict[tuple[str, str], str] = {}  # (task_id, token) → Mcp-Session-Id

_SESSION_TTL: float = 600.0  # 10 minutes — re-initialise after this
_MAX_SESSIONS: int = 256  # cap to prevent unbounded growth

# Tool list cache — MCP tool schemas are global and change infrequently
_tools_cache: list[dict] | None = None
_tools_cache_ts: float = 0.0
_TOOLS_CACHE_TTL: float = 300.0  # 5 minutes

_id_counter = itertools.count(1)

# Hard timeout for individual MCP tool calls (seconds).  The previous value
# of 45s for the HTTP call plus up to ~230s of empty-content polling caused
# hung tools to block the agent loop for minutes.  However, 15s was too
# aggressive — retrieval tools (retrieve_internal, retrieve_pm) run a
# multi-step pipeline (query analysis → embedding → search → reranking)
# that legitimately needs 20-25s.  30s matches the worker-service timeout
# and the transient circuit breaker (4 failures) prevents indefinite retries.
_MCP_TOOL_TIMEOUT: float = 30.0
_MCP_EMPTY_RETRY_DELAY: float = 5.0  # single retry on empty content


def _next_id() -> int:
    return next(_id_counter)


def _evict_stale_sessions() -> None:
    """Remove expired and excess session entries.  Caller must hold ``_lock``."""
    now = time.monotonic()
    stale = [k for k, ts in _initialized_tokens.items() if (now - ts) > _SESSION_TTL]
    for k in stale:
        _initialized_tokens.pop(k, None)
        _session_ids.pop(k, None)
    # Hard cap — evict oldest if still over limit
    if len(_initialized_tokens) > _MAX_SESSIONS:
        oldest = sorted(_initialized_tokens, key=_initialized_tokens.get)
        for k in oldest[: len(_initialized_tokens) - _MAX_SESSIONS]:
            _initialized_tokens.pop(k, None)
            _session_ids.pop(k, None)


def _parse_sse_json(body: str) -> dict:
    """Extract the last JSON-RPC message from an SSE stream body.

    The MCP server may emit multiple SSE events (e.g. progress before
    the final result).  We parse the *last* ``data:`` line so that
    earlier non-result events don't shadow the actual response.
    """
    last_payload: str | None = None
    for line in body.splitlines():
        if line.startswith('data:'):
            payload = line[len('data:') :].strip()
            if payload:
                last_payload = payload
    if last_payload is None:
        msg = 'No data event found in SSE response'
        raise MCPClientError(msg)
    return json.loads(last_payload)


_SERVER_ERROR_THRESHOLD = 500


def _exp_backoff(initial: float, max_delay: float, attempts: int) -> Iterator[float]:
    """Yield *attempts* exponentially increasing delays capped at *max_delay*."""
    delay = initial
    for _ in range(attempts):
        yield min(delay, max_delay)
        delay *= 2


def _rpc(method: str, params: dict, token: str, task_id: str = '') -> Any:
    """Send a JSON-RPC 2.0 request to the MCP server and return the result.

    Retries transient HTTP failures (timeouts, 5xx) up to ``_MAX_RETRIES``
    times with exponential backoff.
    """
    url = MCP_SERVER_URL or ''
    headers: dict[str, str] = {
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
    }
    session_key = (task_id, token)
    session_id = _session_ids.get(session_key)
    if session_id:
        headers['Mcp-Session-Id'] = session_id

    payload = {
        'jsonrpc': '2.0',
        'id': _next_id(),
        'method': method,
        'params': params,
    }

    last_exc: Exception | None = None
    retries = list(_exp_backoff(1.0, 4.0, 2))
    for attempt, delay in enumerate(retries):
        try:
            resp = httpx.post(
                url, json=payload, headers=headers, timeout=_MCP_TOOL_TIMEOUT
            )
            resp.raise_for_status()
            break
        except (httpx.TimeoutException, httpx.HTTPStatusError) as exc:
            last_exc = exc
            is_server_error = (
                isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code >= _SERVER_ERROR_THRESHOLD
            )
            if (
                isinstance(exc, httpx.TimeoutException) or is_server_error
            ) and attempt < len(retries) - 1:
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
        msg = f'MCP {method!r} request failed after {len(retries)} attempts: {last_exc}'
        raise MCPClientError(msg) from last_exc

    # Capture session ID if the server provides one
    new_session_id = resp.headers.get('mcp-session-id')
    if new_session_id:
        _session_ids[session_key] = new_session_id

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


def _ensure_initialized(token: str, task_id: str = '') -> None:
    """Lazily initialise the MCP session for *(task_id, token)* (thread-safe, with TTL)."""
    now = time.monotonic()
    key = (task_id, token)
    ts = _initialized_tokens.get(key)
    if ts is not None and (now - ts) < _SESSION_TTL:
        return
    with _lock:
        ts = _initialized_tokens.get(key)
        if ts is not None and (now - ts) < _SESSION_TTL:
            return
        result = _rpc(
            'initialize',
            {
                'protocolVersion': '2025-03-26',
                'capabilities': {},
                'clientInfo': {'name': 'wavv-agent', 'version': '1.0.0'},
            },
            token,
            task_id,
        )
        _initialized_tokens[key] = now
        _evict_stale_sessions()
        logger.info('MCP session initialised: %s', result)


# Public API — each function requires a bearer *token*


def list_tools(token: str) -> list[dict]:
    """
    Fetch the list of tools the MCP server exposes, with process-level TTL caching.
    Returns a list of tool schema dicts (name, description, inputSchema).

    Tool schemas are global (not per-tenant), so the result is cached for
    _TOOLS_CACHE_TTL seconds to avoid a round-trip on every task.
    """
    global _tools_cache, _tools_cache_ts  # noqa: PLW0603
    now = time.monotonic()
    if _tools_cache is not None and (now - _tools_cache_ts) < _TOOLS_CACHE_TTL:
        return _tools_cache
    _ensure_initialized(token)
    result = _rpc('tools/list', {}, token)
    _tools_cache = result.get('tools', [])
    _tools_cache_ts = now
    return _tools_cache


def _validate_inputs(_tool_name: str, _inputs: dict[str, Any]) -> str | None:
    """Pre-flight validation for known problematic tool contracts.

    Returns an error message string if validation fails, or ``None`` if OK.
    """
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


def call_tool(
    tool_name: str, inputs: dict[str, Any], *, token: str, task_id: str = ''
) -> Any:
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

    _ensure_initialized(token, task_id)
    result = _rpc(
        'tools/call', {'name': tool_name, 'arguments': inputs}, token, task_id
    )

    # Tool-level errors: return structured feedback instead of raising
    if isinstance(result, dict) and result.get('isError'):
        raw_content = result.get('content', '')
        # Extract text from MCP content format
        error_text = _content_to_text(raw_content) if raw_content else 'Unknown error'
        logger.warning('MCP tool %r returned isError=true: %s', tool_name, error_text)
        return _format_error_result(tool_name, inputs, error_text)

    content = result.get('content') if isinstance(result, dict) else result

    # Single fast retry on empty content.  The previous 4-retry loop with
    # backoffs of 15/30/60/80s could block the agent for ~230s on a hung
    # tool.  Now we try once more after a short delay and then surface a
    # structured error so the agent can self-correct.
    if content is None or content in ([], ''):
        logger.info(
            'MCP tool %r returned empty content — retrying in %.0fs',
            tool_name,
            _MCP_EMPTY_RETRY_DELAY,
        )
        time.sleep(_MCP_EMPTY_RETRY_DELAY)
        try:
            result = _rpc(
                'tools/call',
                {'name': tool_name, 'arguments': inputs},
                token,
                task_id,
            )
        except MCPClientError as exc:
            logger.warning(
                'MCP tool %r retry failed: %s',
                tool_name,
                exc,
            )
            return _format_error_result(
                tool_name,
                inputs,
                f'Tool returned empty content and retry failed ({exc}).',
            )

        content = result.get('content') if isinstance(result, dict) else result
        if content is None or content in ([], ''):
            logger.warning(
                'MCP tool %r still empty after retry. Inputs: %s',
                tool_name,
                ', '.join(f'{k}={v!r}' for k, v in inputs.items()) or '(none)',
            )
            return _format_error_result(
                tool_name,
                inputs,
                f'Tool returned empty content after retry '
                f'(~{_MCP_TOOL_TIMEOUT + _MCP_EMPTY_RETRY_DELAY:.0f}s total).',
            )

    # Check for known boolean param mismatches between request and response
    _boolean_param_pairs = [
        ('external_search_enabled', 'externalSearchEnabled'),
    ]
    if isinstance(content, dict | list):
        _resp_flat = (
            content
            if isinstance(content, dict)
            else (content[0] if content and isinstance(content[0], dict) else {})
        )
        _warn_parts: list[str] = []
        for snake_key, camel_key in _boolean_param_pairs:
            req_val = inputs.get(snake_key, inputs.get(camel_key))
            if req_val is None:
                continue
            resp_val = _resp_flat.get(camel_key, _resp_flat.get(snake_key))
            if resp_val is not None and bool(resp_val) != bool(req_val):
                _warn_parts.append(
                    f'PARAM MISMATCH: You sent {snake_key}={req_val} but the '
                    f'response shows {camel_key}={resp_val}. The server may '
                    f'have overridden your parameter. Verify your results '
                    f'account for this.'
                )
        if _warn_parts:
            logger.warning(
                'MCP tool %r param mismatch: %s', tool_name, ' | '.join(_warn_parts)
            )
            if isinstance(content, dict):
                content['_param_warnings'] = _warn_parts
            elif isinstance(content, list):
                content.append({'_param_warnings': _warn_parts})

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
    return json.dumps(content, default=str)
