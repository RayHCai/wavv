"""Shared LLM utilities — client singleton, prompt helpers, response parsing."""

from __future__ import annotations

import logging
from typing import Any

import anthropic

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Shared Anthropic client (singleton per process)
# ---------------------------------------------------------------------------

_client: anthropic.Anthropic | None = None


def get_client() -> anthropic.Anthropic:
    """Return the shared Anthropic client, creating it on first call."""
    global _client  # noqa: PLW0603
    if _client is None:
        _client = anthropic.Anthropic()
    return _client


def _strip_parsed(block: Any) -> dict:
    """Dump a content block, removing SDK-internal ``parsed_output``."""
    d = block.model_dump() if hasattr(block, 'model_dump') else dict(block)
    d.pop('parsed_output', None)
    return d


# ---------------------------------------------------------------------------
# Prompt helpers
# ---------------------------------------------------------------------------


def system_with_cache(text: str) -> list[dict[str, Any]]:
    """Wrap a system prompt string in a content block list with cache_control.

    Anthropic prompt caching caches the prefix of the request (system blocks,
    tools, then messages in order).  Marking the system block as ``ephemeral``
    means the system prompt + tool schemas are cached across repeated calls
    with the same prefix — giving a 90% read discount on input tokens.
    """
    return [{'type': 'text', 'text': text, 'cache_control': {'type': 'ephemeral'}}]


def truncate_text(
    text: str,
    max_chars: int = 12_000,
    suffix: str = '\n... [truncated]',
) -> str:
    """Truncate *text* to *max_chars*, appending *suffix* if truncated."""
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + suffix


# ---------------------------------------------------------------------------
# Response parsing
# ---------------------------------------------------------------------------


def extract_tool_call(response: Any, tool_name: str) -> dict[str, Any] | None:
    """Extract the first tool_use block matching *tool_name* from a response.

    Returns the tool input dict, or ``None`` if not found.
    """
    for block in response.content:
        if block.type == 'tool_use' and block.name == tool_name:
            return block.input
    return None


def extract_text(response: Any) -> str:
    """Concatenate all text blocks from an Anthropic response."""
    return ''.join(b.text for b in response.content if b.type == 'text')


# ---------------------------------------------------------------------------
# Traced LLM call helper
# ---------------------------------------------------------------------------


def traced_llm_call(
    *,
    model: str,
    max_tokens: int,
    messages: list[dict[str, Any]],
    system: list[dict[str, Any]] | str | None = None,
    tools: list[dict] | None = None,
    tool_choice: dict[str, str] | None = None,
    call_budget: Any | None = None,
    tracer: Any | None = None,
    trace_name: str = '',
    parent_span: Any | None = None,
) -> Any:
    """Make an LLM call with automatic budget consumption and tracing.

    Wraps the common pattern of:
      1. get_client().messages.create(...)
      2. call_budget.consume()
      3. tracer.llm_call(...)

    Returns the raw Anthropic response object.
    """
    kwargs: dict[str, Any] = {
        'model': model,
        'max_tokens': max_tokens,
        'messages': messages,
    }
    if system is not None:
        kwargs['system'] = system
    if tools is not None:
        kwargs['tools'] = tools
    if tool_choice is not None:
        kwargs['tool_choice'] = tool_choice

    response = get_client().messages.create(**kwargs)

    if call_budget is not None:
        call_budget.consume()

    if tracer is not None:
        trace_kwargs: dict[str, Any] = {
            'model': model,
            'prompt': messages,
            'response': [_strip_parsed(b) for b in response.content],
            'name': trace_name,
            'usage': response.usage,
        }
        if parent_span is not None:
            trace_kwargs['parent'] = parent_span
        tracer.llm_call(**trace_kwargs)

    return response


# ---------------------------------------------------------------------------
# Budget helpers
# ---------------------------------------------------------------------------


def has_budget(call_budget: Any | None, min_remaining: int = 1) -> bool:
    """Return True if *call_budget* is None (unlimited) or has >= *min_remaining* calls."""
    if call_budget is None:
        return True
    return call_budget.remaining >= min_remaining


# ---------------------------------------------------------------------------
# Forced tool-use shorthand
# ---------------------------------------------------------------------------


def llm_tool_call(
    *,
    model: str,
    max_tokens: int,
    messages: list[dict[str, Any]],
    system: list[dict[str, Any]] | str | None = None,
    tool_schema: dict,
    tool_name: str,
    call_budget: Any | None = None,
    tracer: Any | None = None,
    trace_name: str = '',
    parent_span: Any | None = None,
) -> dict[str, Any] | None:
    """Make an LLM call with forced tool use and extract the result.

    Combines :func:`traced_llm_call` with ``tool_choice={"type": "tool",
    "name": tool_name}`` and :func:`extract_tool_call`, returning the tool
    input dict or ``None`` if the tool was not called.
    """
    response = traced_llm_call(
        model=model,
        max_tokens=max_tokens,
        messages=messages,
        system=system,
        tools=[tool_schema],
        tool_choice={'type': 'tool', 'name': tool_name},
        call_budget=call_budget,
        tracer=tracer,
        trace_name=trace_name,
        parent_span=parent_span,
    )
    return extract_tool_call(response, tool_name)
