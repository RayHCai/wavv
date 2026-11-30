from __future__ import annotations

import logging
from typing import Any

from app.schemas.types import TaskRequest
from app.services.agent.core_api_client import get_core_api_client
from app.services.agent.llm_utils import get_client

from .constants import _CONTENT_DELTA_FLUSH_CHARS, get_tool_display_name

logger = logging.getLogger(__name__)


def _stream_llm_call(  # noqa: PLR0915
    *,
    model: str,
    max_tokens: int,
    system: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    messages: list[dict[str, Any]],
    task: TaskRequest,
    round_num: int = 0,
) -> Any:
    """Call ``client.messages.stream`` and forward events to core-api.

    Returns the same ``Message`` object the non-streaming ``create`` call
    would return so the rest of the executor pipeline (block iteration,
    tool dispatch, etc.) is unchanged.

    Streaming events forwarded to core-api:

    * ``thinking``       — emitted once at stream start
    * ``content_delta``  — emitted for batches of streamed text
    * ``tool_use``       — emitted when the model commits to a tool call
    """
    core_api = get_core_api_client()
    agent_task_id = task.agent_task_id
    auth_token = task.auth_token

    # Signal that the model has started thinking — useful for UI feedback
    # while the cached prefix is being processed.
    core_api.push_stream_event(agent_task_id, auth_token, 'thinking', {'model': model})

    text_buffer: list[str] = []
    text_buffer_len = 0
    reasoning_buffer: list[str] = []
    reasoning_buffer_len = 0

    # For rounds > 0, suppress intermediate thinking text that appears
    # before tool calls.  We buffer text and only flush it to the frontend
    # if the response turns out to contain NO tool_use blocks (i.e. it is
    # the final answer).  The full Message object is still returned intact.
    _suppress_text = round_num > 0
    _saw_tool_use = False

    def _flush_text() -> None:
        nonlocal text_buffer_len
        if not text_buffer:
            return
        # When suppressing, accumulate but don't send to frontend yet.
        if _suppress_text and not _saw_tool_use:
            # We haven't seen a tool_use yet — keep buffering in case
            # this turns out to be a final-answer-only round.
            return
        if _suppress_text and _saw_tool_use:
            # Intermediate thinking text before/between tool calls — discard.
            text_buffer.clear()
            text_buffer_len = 0
            return
        chunk = ''.join(text_buffer)
        text_buffer.clear()
        text_buffer_len = 0
        core_api.push_stream_event(
            agent_task_id, auth_token, 'content_delta', {'text': chunk}
        )

    def _force_flush_text() -> None:
        """Unconditionally flush text buffer to frontend (used at stream end
        for final-answer rounds that had no tool calls)."""
        nonlocal text_buffer_len
        if not text_buffer:
            return
        chunk = ''.join(text_buffer)
        text_buffer.clear()
        text_buffer_len = 0
        core_api.push_stream_event(
            agent_task_id, auth_token, 'content_delta', {'text': chunk}
        )

    def _flush_reasoning() -> None:
        nonlocal reasoning_buffer_len
        if not reasoning_buffer:
            return
        chunk = ''.join(reasoning_buffer)
        reasoning_buffer.clear()
        reasoning_buffer_len = 0
        core_api.push_stream_event(
            agent_task_id, auth_token, 'reasoning', {'text': chunk}
        )

    with get_client().messages.stream(
        model=model,
        max_tokens=max_tokens,
        system=system,
        tools=tools,
        messages=messages,
    ) as stream:
        for event in stream:
            etype = getattr(event, 'type', None)

            if etype == 'content_block_start':
                # If a tool_use block is opening, push a tool_use event so
                # the UI can render the tool name immediately.  Tool input
                # arguments stream as input_json deltas — we forward only
                # the tool name + id here; final args are visible in the
                # done event submitted at task end.
                block = getattr(event, 'content_block', None)
                if block is not None and getattr(block, 'type', None) == 'tool_use':
                    _saw_tool_use = True
                    # Flush any pending text before announcing a tool call
                    _flush_text()
                    tool_name = getattr(block, 'name', None) or ''
                    core_api.push_stream_event(
                        agent_task_id,
                        auth_token,
                        'tool_use',
                        {
                            'tool_name': tool_name,
                            'tool_use_id': getattr(block, 'id', None),
                            'display_name': get_tool_display_name(tool_name),
                        },
                    )

            elif etype == 'content_block_delta':
                delta = getattr(event, 'delta', None)
                if delta is None:
                    continue
                dtype = getattr(delta, 'type', None)
                if dtype == 'text_delta':
                    text = getattr(delta, 'text', '') or ''
                    if text:
                        # Flushing reasoning before visible text keeps the
                        # event order coherent for the UI.
                        _flush_reasoning()
                        text_buffer.append(text)
                        text_buffer_len += len(text)
                        if text_buffer_len >= _CONTENT_DELTA_FLUSH_CHARS:
                            _flush_text()
                elif dtype == 'thinking_delta':
                    # Extended-thinking deltas — forward as 'reasoning' events
                    # so the UI can render the model's internal monologue
                    # alongside the visible output.
                    rtext = getattr(delta, 'thinking', '') or ''
                    if rtext:
                        _flush_text()
                        reasoning_buffer.append(rtext)
                        reasoning_buffer_len += len(rtext)
                        if reasoning_buffer_len >= _CONTENT_DELTA_FLUSH_CHARS:
                            _flush_reasoning()
                # input_json_delta is intentionally not forwarded — the final
                # values are present in the completed Message returned below.

            elif etype == 'content_block_stop':
                # End of a block — make sure any buffered text/reasoning
                # is delivered before the next block starts.
                _flush_text()
                _flush_reasoning()

        # Make sure any trailing buffered text/reasoning is sent.
        # If suppression was active but no tool_use was seen, this is a
        # final-answer round — force-flush text to the frontend.
        if _suppress_text and not _saw_tool_use:
            _force_flush_text()
        else:
            _flush_text()
        _flush_reasoning()

        # get_final_message() returns the same Message structure that
        # messages.create() would have produced, so the caller can keep
        # using `response.content`, `response.stop_reason`, etc.
        return stream.get_final_message()
