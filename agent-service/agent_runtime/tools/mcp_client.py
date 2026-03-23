from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Chunk ID extraction — RAG citations use [ID: <hex>] format
_CHUNK_ID_RE = re.compile(r'\[ID:\s*([a-f0-9]{16,})\]')
_MAX_AUTO_RESOLVE_CHUNKS = 8
_MAX_TOTAL_CHUNK_CHARS = 20_000
_PER_CHUNK_CHAR_LIMIT = 4_000

# Keys that indicate a parent/source document ID in chunk tool responses
_PARENT_DOC_ID_KEYS = frozenset(
    {
        'document_id',
        'documentId',
        'parent_document_id',
        'parentDocumentId',
        'source_document_id',
        'sourceDocumentId',
        'file_id',
        'fileId',
        'doc_id',
        'docId',
    }
)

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
        msg = f"MCP {method!r} error code={err.get('code')}: {err.get('message')}"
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


# ---------------------------------------------------------------------------
# Conversation polling (Items 1 + 2 + 6).
#
# RAG conversation responses typically take 30-60+ seconds to populate.
# The client wraps the async create → poll → get cycle into a single
# synchronous call so the agent never sees `response: null`.
# The get_conversation tool is hidden from the agent's tool catalog.
# ---------------------------------------------------------------------------

_CONV_POLL_INITIAL_DELAY = 10.0  # seconds before first poll
_CONV_POLL_MAX_DELAY = 20.0  # cap on per-poll sleep
_CONV_POLL_BACKOFF = 1.5  # multiplier each iteration
_CONV_POLL_TIMEOUT = 120.0  # total wall-clock limit

_CREATE_CONV_KEYWORDS = {'create_conversation', 'create_chat', 'start_conversation'}
_GET_CONV_KEYWORDS = {'get_conversation', 'get_chat', 'retrieve_conversation'}

# Phrases that indicate a "searched but found nothing" RAG response (Item 6)
_NOT_FOUND_PHRASES = (
    "i don't have that information",
    'not mentioned in the documents',
    'no relevant information',
    "i couldn't find",
    'no information available',
    'not found in the provided',
    "i don't have access to",
    'no documents contain',
    'unable to find',
    'not available in',
    'no results found',
    'i could not find',
    'no matching documents',
)

# Phrases indicating partial/related content found but not the specific value
_PARTIAL_PHRASES = (
    'does not specify',
    'does not include the specific',
    'not explicitly stated',
    'could not determine the exact',
    'does not contain the exact',
    'no specific',
    'while the documents mention',
    'but the specific',
    'related to your query',
    'found references to',
)


def detect_conversation_tools(mcp_tools: list[dict]) -> tuple[str, str, str] | None:
    """Detect the async create/get conversation tool pair from the MCP catalog.

    Returns ``(create_tool_name, get_tool_name, get_id_param)`` or ``None``.
    """
    create_name: str | None = None
    get_name: str | None = None
    get_id_param: str | None = None

    for t in mcp_tools:
        tname = (t.get('name') or '').lower()
        if any(kw in tname for kw in _CREATE_CONV_KEYWORDS):
            create_name = t['name']
        elif any(kw in tname for kw in _GET_CONV_KEYWORDS):
            get_name = t['name']
            # Inspect schema to find the ID parameter for the get tool
            schema = t.get('inputSchema', t.get('input_schema', {}))
            required = schema.get('required', [])
            props = schema.get('properties', {})
            for pname in required:
                if (
                    'id' in pname.lower()
                    and props.get(pname, {}).get('type') == 'string'
                ):
                    get_id_param = pname
                    break
            if not get_id_param:
                for pname in required:
                    if props.get(pname, {}).get('type') == 'string':
                        get_id_param = pname
                        break
            if not get_id_param and required:
                get_id_param = required[0]

    if create_name and get_name and get_id_param:
        return (create_name, get_name, get_id_param)
    return None


def _deep_find(data: Any, target_keys: set[str]) -> str | None:
    """Recursively search *data* for the first non-empty value at a *target_key*.

    Recurses into both nested dicts and lists so that structures like
    ``{"messages": [{"response": "..."}]}`` are found.
    """
    if isinstance(data, dict):
        for key, val in data.items():
            if key in target_keys and val:
                if isinstance(val, str):
                    return val
                if isinstance(val, int):
                    return str(val)
                # Non-primitive value (dict/list) — still counts as found
                return json.dumps(val) if not isinstance(val, str) else val
        # Recurse into nested dicts and lists
        for val in data.values():
            found = _deep_find(val, target_keys)
            if found:
                return found
    elif isinstance(data, list):
        for item in data:
            found = _deep_find(item, target_keys)
            if found:
                return found
    return None


# CUID2 pattern: 'c' prefix + 24+ base-36 chars (used by Prisma / many MCP servers)
_CUID_RE = re.compile(r'\bc[a-z0-9]{24,}\b')


def _extract_conversation_id(content: Any) -> str | None:
    """Extract a conversation/chat ID from a create_conversation response.

    Handles nested response structures like ``data.conversation.id``.
    """
    text = _content_to_text(content)

    # Try JSON parse first
    try:
        data = json.loads(text.strip()) if isinstance(text, str) else None
    except (json.JSONDecodeError, ValueError):
        data = None

    _id_keys = {'conversation_id', 'conversationId', 'chat_id', 'chatId', 'id'}

    # Deep search through JSON structure (handles data.conversation.id etc.)
    if isinstance(data, dict):
        found = _deep_find(data, _id_keys)
        if found:
            return found

    # Fallback: content may already be a dict (not stringified)
    if isinstance(content, dict):
        found = _deep_find(content, _id_keys)
        if found:
            return found

    # Regex fallbacks for IDs in plain text
    if isinstance(text, str):
        # UUID
        m = re.search(
            r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',
            text,
        )
        if m:
            return m.group()
        # CUID2 (Prisma-style)
        m = _CUID_RE.search(text)
        if m:
            return m.group()
    return None


def _has_substantive_response(content: Any) -> bool:
    """Return True if a get_conversation result contains a non-null response.

    Handles nested structures like ``data.message.response``.
    """
    text = _content_to_text(content)
    if not text or text.strip() in ('', 'null', 'None', '{}'):
        return False

    try:
        data = json.loads(text.strip()) if isinstance(text, str) else None
    except (json.JSONDecodeError, ValueError):
        data = None

    if isinstance(data, dict):
        # Deep search for response/answer/content fields
        found = _deep_find(data, {'response', 'answer'})
        if found:
            return bool(found.strip())
        # Also check top-level 'content' (but not recursively to avoid
        # matching MCP content wrappers)
        resp = data.get('response') or data.get('answer') or data.get('content')
        if resp is None:
            return False
        if isinstance(resp, str) and not resp.strip():
            return False
        return True

    # Non-JSON but non-empty text → treat as substantive
    return bool(text.strip())


_RESPONSE_CHECK_SCHEMA: dict = {
    'name': 'response_check',
    'description': 'Determine if a conversation API response contains a completed answer.',
    'input_schema': {
        'type': 'object',
        'required': ['ready'],
        'properties': {
            'ready': {
                'type': 'boolean',
                'description': (
                    'true if the response contains a completed, substantive answer '
                    '(actual text content — not just status metadata). '
                    'false if the response indicates processing/pending/empty state '
                    'or has null/empty answer fields.'
                ),
            },
        },
    },
}

_RESPONSE_CHECK_SYSTEM = (
    'You are checking whether an API response from a conversation/chat '
    'service contains a completed answer.\n\n'
    'A response is READY (true) if it contains actual answer text or '
    'substantive content — even if the answer says the information was '
    'not found.\n'
    'A response is NOT READY (false) if it shows processing/pending '
    'status, has null or empty response fields, or contains only '
    'metadata without an actual answer.\n\n'
    'Use the response_check tool to respond.'
)

_anthropic_poll_client = None


def _get_poll_client():
    global _anthropic_poll_client  # noqa: PLW0603
    if _anthropic_poll_client is None:
        import anthropic

        _anthropic_poll_client = anthropic.Anthropic()
    return _anthropic_poll_client


def _llm_response_is_ready(content: Any) -> bool:
    """Use a lightweight LLM call to decide if a poll response is ready.

    Falls back to :func:`_has_substantive_response` if the LLM call fails.
    """
    text = _content_to_text(content)
    if not text or text.strip() in ('', 'null', 'None', '{}'):
        return False

    try:
        client = _get_poll_client()
        # Truncate to limit token usage
        check_text = text[:4000]

        response = client.messages.create(
            model='claude-haiku-4-5-20251001',
            max_tokens=64,
            system=_RESPONSE_CHECK_SYSTEM,
            tools=[_RESPONSE_CHECK_SCHEMA],
            tool_choice={'type': 'any'},
            messages=[
                {
                    'role': 'user',
                    'content': f'Is this response ready?\n\n{check_text}',
                }
            ],
        )

        for block in response.content:
            if block.type == 'tool_use' and block.name == 'response_check':
                ready = block.input.get('ready', False)
                logger.info(
                    'LLM poll check: ready=%s (content preview: %.200s)', ready, text
                )
                return bool(ready)
    except Exception as exc:
        logger.warning('LLM poll check failed (%s) — falling back to heuristic', exc)
        return _has_substantive_response(content)

    return False


def _classify_rag_response(content: Any) -> Any:
    """Classify a completed RAG response into FOUND, PARTIAL, or NOT_FOUND.

    Three-tier classification:
    - **FOUND** (no tag): substantive answer with specific values.
    - **PARTIAL** (``[RAG_PARTIAL]``): related content found but the
      specific requested value is missing — reformulation may help.
    - **NOT_FOUND** (``[RAG_NOT_FOUND]``): no relevant information at all
      — retrying will not yield different results.

    Returns the original content, annotated with a tag when applicable.
    The return type is unchanged so callers need no modification.
    """
    text = _content_to_text(content)
    text_lower = (text or '').lower()
    is_not_found = any(phrase in text_lower for phrase in _NOT_FOUND_PHRASES)
    is_partial = any(phrase in text_lower for phrase in _PARTIAL_PHRASES)

    if is_partial:
        # PARTIAL takes priority when both signals present — the response
        # contains *some* related content, so reformulation may help.
        annotation = (
            '\n\n[RAG_PARTIAL] The search found related content but NOT the '
            'specific value you requested. The documents may contain this '
            'information under different terminology or in a different section. '
            'You may retry with:\n'
            '- Different search terms (synonyms, abbreviations, formal names)\n'
            '- A broader or narrower query scope\n'
            '- A different tool if available (e.g. structured search vs chat)\n'
            'You have a limited number of retry attempts for partial results.'
        )
    elif is_not_found:
        annotation = (
            '\n\n[RAG_NOT_FOUND] The search completed but the RAG service '
            'indicated the requested information was not found in the documents. '
            'Do NOT retry with rephrased queries — the documents do not contain '
            'this information. Proceed with available data and flag the gap in '
            'missing_documents.'
        )
    else:
        return content

    if isinstance(content, list):
        return [*content, {'type': 'text', 'text': annotation}]
    return str(content) + annotation


def call_conversation_tool_sync(
    create_tool_name: str,
    get_tool_name: str,
    get_id_param: str,
    inputs: dict[str, Any],
    *,
    token: str,
) -> Any:
    """Create a RAG conversation and poll until the response is ready.

    Wraps the async create → poll → get cycle into a single synchronous call.
    The agent never sees ``response: null`` — it gets a completed answer or a
    clear timeout error.

    Returns the classified response content (with Item 6 ``found`` tagging).
    """
    # Step 1: create the conversation
    create_result = call_tool(create_tool_name, inputs, token=token)
    logger.info('Conversation created via %s', create_tool_name)

    # Step 2: extract conversation ID
    conv_id = _extract_conversation_id(create_result)
    if conv_id is None:
        # Response may already be complete (synchronous server)
        if _has_substantive_response(create_result):
            logger.info('Conversation response was immediate (no polling needed)')
            return _classify_rag_response(create_result)
        msg = (
            f'Could not extract conversation ID from {create_tool_name} response '
            f'and the response has no substantive content: {create_result}'
        )
        raise MCPClientError(msg)

    logger.info(
        'Conversation %s created — polling %s for result', conv_id, get_tool_name
    )

    # Step 3: poll with exponential backoff
    delay = _CONV_POLL_INITIAL_DELAY
    elapsed = 0.0

    while elapsed < _CONV_POLL_TIMEOUT:
        time.sleep(delay)
        elapsed += delay

        try:
            get_result = call_tool(
                get_tool_name,
                {get_id_param: conv_id},
                token=token,
            )
        except MCPClientError:
            logger.warning(
                'Poll for conversation %s failed (%.0fs elapsed) — retrying',
                conv_id,
                elapsed,
            )
            delay = min(delay * _CONV_POLL_BACKOFF, _CONV_POLL_MAX_DELAY)
            continue

        logger.debug(
            'Poll result for conversation %s (%.0fs elapsed): %.500s',
            conv_id,
            elapsed,
            _content_to_text(get_result),
        )

        if _llm_response_is_ready(get_result):
            logger.info(
                'Conversation %s ready after %.0fs',
                conv_id,
                elapsed,
            )
            return _classify_rag_response(get_result)

        next_delay = min(delay * _CONV_POLL_BACKOFF, _CONV_POLL_MAX_DELAY)
        logger.info(
            'Conversation %s not ready (%.0fs elapsed), next poll in %.0fs',
            conv_id,
            elapsed,
            next_delay,
        )
        delay = next_delay

    msg = (
        f'Conversation {conv_id} did not complete within '
        f'{_CONV_POLL_TIMEOUT:.0f}s. The RAG service may be overloaded or '
        f'the query may require more processing time.'
    )
    raise MCPClientError(msg)


# ---------------------------------------------------------------------------
# Parallel conversation polling
# ---------------------------------------------------------------------------


async def _poll_conversation_async(
    conv_id: str,
    get_tool_name: str,
    get_id_param: str,
    token: str,
) -> Any:
    """Async polling loop for a single conversation."""
    import asyncio

    delay = _CONV_POLL_INITIAL_DELAY
    elapsed = 0.0

    while elapsed < _CONV_POLL_TIMEOUT:
        await asyncio.sleep(delay)
        elapsed += delay

        try:
            get_result = call_tool(
                get_tool_name,
                {get_id_param: conv_id},
                token=token,
            )
        except MCPClientError:
            logger.warning(
                'Async poll for conversation %s failed (%.0fs) — retrying',
                conv_id,
                elapsed,
            )
            delay = min(delay * _CONV_POLL_BACKOFF, _CONV_POLL_MAX_DELAY)
            continue

        if _llm_response_is_ready(get_result):
            logger.info('Conversation %s ready after %.0fs', conv_id, elapsed)
            return _classify_rag_response(get_result)

        delay = min(delay * _CONV_POLL_BACKOFF, _CONV_POLL_MAX_DELAY)

    msg = f'Conversation {conv_id} did not complete within {_CONV_POLL_TIMEOUT:.0f}s.'
    raise MCPClientError(msg)


def call_multiple_conversations_sync(  # noqa: PLR0912
    create_tool_name: str,
    get_tool_name: str,
    get_id_param: str,
    inputs_list: list[dict[str, Any]],
    *,
    token: str,
) -> list[Any]:
    """Create multiple conversations and poll them concurrently.

    Creates all conversations sequentially (fast, no polling), then polls
    all pending ones in parallel via ``asyncio.gather``.

    Returns a list of results in the same order as *inputs_list*.
    Failed conversations return an error dict instead of raising.
    """
    import asyncio

    # Step 1: create all conversations sequentially
    conversations: list[tuple[str | None, Any]] = []
    for inputs in inputs_list:
        try:
            create_result = call_tool(create_tool_name, inputs, token=token)
            conv_id = _extract_conversation_id(create_result)
            if conv_id is None and _has_substantive_response(create_result):
                conversations.append((None, _classify_rag_response(create_result)))
            elif conv_id:
                conversations.append((conv_id, None))
            else:
                conversations.append(
                    (None, {'error': 'Could not extract conversation ID'})
                )
        except Exception as exc:
            conversations.append((None, {'error': str(exc)}))

    # Step 2: poll all pending conversations concurrently
    pending = [(i, cid) for i, (cid, _) in enumerate(conversations) if cid is not None]

    if not pending:
        return [result for _, result in conversations]

    async def _poll_all() -> list[Any]:
        tasks = [
            _poll_conversation_async(cid, get_tool_name, get_id_param, token)
            for _, cid in pending
        ]
        return await asyncio.gather(*tasks, return_exceptions=True)

    # Run async polling (handle both sync and async calling contexts)
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    if loop is not None and loop.is_running():
        import concurrent.futures

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            poll_results = pool.submit(lambda: asyncio.run(_poll_all())).result()
    else:
        poll_results = asyncio.run(_poll_all())

    # Step 3: merge results
    results: list[Any] = [result for _, result in conversations]
    for (idx, _), poll_result in zip(pending, poll_results, strict=True):
        if isinstance(poll_result, Exception):
            results[idx] = {'error': str(poll_result)}
        else:
            results[idx] = poll_result

    return results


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
        msg = f"MCP resource read {uri!r} returned an error: {result.get('content')}"
        raise MCPClientError(msg)
    return result


def call_tool(tool_name: str, inputs: dict[str, Any], *, token: str) -> Any:
    """
    Invoke *tool_name* on the MCP server with *inputs*.
    Returns the tool's output (JSON-decoded).
    """
    _ensure_initialized(token)
    result = _rpc('tools/call', {'name': tool_name, 'arguments': inputs}, token)
    if isinstance(result, dict) and result.get('isError'):
        msg = f"MCP tool {tool_name!r} returned an error: {result.get('content')}"
        raise MCPClientError(msg)
    return result.get('content') if isinstance(result, dict) else result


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


# Chunk ID extraction and resolution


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


def _extract_parent_doc_id(content: Any) -> str | None:
    """Recursively search a chunk tool response for a parent document ID.

    Chunk retrieval responses often embed the source/parent document ID
    under keys like ``document_id``, ``parentDocumentId``, etc.  Surfacing
    this ID lets the agent bridge from RAG chunk → downloadable document.
    """
    if isinstance(content, dict):
        for key in _PARENT_DOC_ID_KEYS:
            val = content.get(key)
            if isinstance(val, str) and val:
                return val
        for val in content.values():
            found = _extract_parent_doc_id(val)
            if found:
                return found
    elif isinstance(content, list):
        for item in content:
            found = _extract_parent_doc_id(item)
            if found:
                return found
    return None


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


def resolve_chunks(
    chunk_ids: list[str],
    *,
    token: str,
    chunk_tool_name: str,
    chunk_param_name: str,
    max_chunks: int = _MAX_AUTO_RESOLVE_CHUNKS,
) -> dict[str, dict[str, str | None]]:
    """Call the chunk retrieval MCP tool for each chunk ID.

    Returns ``{chunk_id: {"text": ..., "parent_document_id": ...}}``.
    The parent document ID is extracted from the raw response when available,
    enabling the agent to bridge from chunk → parent document → download.
    """
    resolved: dict[str, dict[str, str | None]] = {}
    for cid in chunk_ids[:max_chunks]:
        try:
            result = call_tool(chunk_tool_name, {chunk_param_name: cid}, token=token)
            text = _content_to_text(result)
            parent_doc_id = _extract_parent_doc_id(result)
            resolved[cid] = {'text': text, 'parent_document_id': parent_doc_id}
            if parent_doc_id:
                logger.info(
                    'Chunk %s belongs to parent document %s', cid, parent_doc_id
                )
        except Exception as exc:
            logger.warning(
                'Failed to resolve chunk %s via %s: %s', cid, chunk_tool_name, exc
            )
    return resolved


def format_resolved_chunks(resolved: dict[str, dict[str, str | None]]) -> str:
    """Format resolved chunks as text to append to tool results.

    When parent document IDs are available, they are shown next to each chunk
    so the agent can bridge to download_file without an extra tool call.
    """
    if not resolved:
        return ''

    # Collect unique parent document IDs across all chunks
    parent_ids: dict[str, list[str]] = {}  # doc_id -> [chunk_ids]
    for cid, info in resolved.items():
        pid = info.get('parent_document_id')
        if pid:
            parent_ids.setdefault(pid, []).append(cid)

    parts = [
        '\n\n--- Resolved source document chunks ---',
        'The following chunks contain the full source text behind the '
        'citations above. Use this content for grounded analysis.',
    ]

    # Surface parent document IDs prominently so the agent can bridge to download
    if parent_ids:
        parts.append(
            '\nSource documents identified from chunks (use these IDs with '
            'get_document_ocr_download_url + download_file if you need the '
            'actual file for programmatic processing):'
        )
        for pid, cids in parent_ids.items():
            parts.append(f'  - document {pid} (from chunks: {", ".join(cids)})')
        parts.append('')

    total = 0
    for cid, info in resolved.items():
        if total >= _MAX_TOTAL_CHUNK_CHARS:
            parts.append('\n[... remaining chunks omitted for brevity]')
            break
        content = info.get('text') or ''
        parent_doc = info.get('parent_document_id')
        parent_label = f' (parent document: {parent_doc})' if parent_doc else ''
        display = content
        if len(display) > _PER_CHUNK_CHAR_LIMIT:
            display = display[:_PER_CHUNK_CHAR_LIMIT] + '\n... [truncated]'
        parts.append(f'[Chunk {cid}]{parent_label}:\n{display}\n')
        total += len(display)
    return '\n'.join(parts)


# Schema-based chunk tool detection


_CHUNK_TOOL_KEYWORDS = {'chunk', 'source_chunk', 'get_chunk', 'retrieve_chunk'}
_CHUNK_PARAM_KEYWORDS = {'chunk_id', 'id', 'source_id'}


def detect_chunk_tool(mcp_tools: list[dict]) -> tuple[str, str] | None:
    """Detect the chunk retrieval tool from the MCP catalog by inspecting schemas.

    Scans the tool catalog for a tool whose name or description indicates
    chunk retrieval (used for resolving RAG ``[ID: <hex>]`` citations) and
    that has a single required string parameter suitable for a chunk ID.

    Returns ``(tool_name, param_name)`` or ``None`` if no match is found.
    No LLM call is needed — this is pure schema inspection.
    """
    for t in mcp_tools:
        name = (t.get('name') or '').lower()
        desc = (t.get('description') or '').lower()

        # Check if the tool name or description suggests chunk retrieval
        name_match = any(kw in name for kw in _CHUNK_TOOL_KEYWORDS)
        desc_match = 'chunk' in desc and any(
            w in desc for w in ('retriev', 'fetch', 'get', 'read', 'source')
        )
        if not (name_match or desc_match):
            continue

        # Inspect the input schema for a single required string param
        schema = t.get('inputSchema', t.get('input_schema', {}))
        props = schema.get('properties', {})
        required = schema.get('required', [])

        # Prefer a required string parameter whose name suggests an ID
        for param_name in required:
            param_def = props.get(param_name, {})
            if param_def.get('type') == 'string':
                return (t['name'], param_name)

        # Fallback: if there's exactly one required param, use it
        if len(required) == 1:
            return (t['name'], required[0])

    return None
