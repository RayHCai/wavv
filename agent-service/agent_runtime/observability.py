from __future__ import annotations

import logging
from collections.abc import Generator
from contextlib import contextmanager, suppress
from typing import Any

from shared.observability import get_langfuse_client

logger = logging.getLogger(__name__)


# Helpers


class _ToolSpanHandle:
    """Mutable handle yielded by ``AgentTracer.tool_span()``."""

    __slots__ = ('output',)

    def __init__(self) -> None:
        self.output: Any = None

    def set_output(self, value: Any) -> None:
        self.output = value


# Tracer


class AgentTracer:
    """
    Thin wrapper around a Langfuse Trace that exposes helper methods for
    the common agent lifecycle events.
    """

    def __init__(
        self,
        task_id: str,
        input_data: dict | None = None,
    ) -> None:
        self.task_id = task_id
        self._trace = None
        self._client = get_langfuse_client()

        if self._client is not None:
            try:
                self._trace = self._client.trace(
                    id=task_id,
                    name=f'agent-task:{task_id}',
                    input=input_data,
                )
                logger.info('Langfuse tracing enabled | task_id=%s', task_id)
            except Exception as exc:
                logger.warning(
                    'Langfuse trace creation failed (tracing disabled): %s', exc
                )

    def llm_call(
        self,
        model: str,
        prompt: Any,
        response: Any,
        name: str = 'llm-call',
        metadata: dict | None = None,
        parent: Any | None = None,
    ) -> None:
        """Record an LLM call as a Generation span.

        Pass *parent* (a span returned by the ``span()`` context manager) to
        nest the generation inside that span rather than at the trace level.
        """
        if self._trace is None:
            return
        try:
            node = parent if parent is not None else self._trace
            node.generation(
                name=name,
                model=model,
                input=prompt,
                output=response,
                metadata=metadata or {},
            )
        except Exception as exc:
            logger.debug('Langfuse llm_call error: %s', exc)

    def tool_call(
        self,
        tool: str,
        inputs: dict,
        output: Any,
        error: str | None = None,
        parent: Any | None = None,
    ) -> None:
        """Record a tool invocation as a Span (instant — no duration).

        For spans that wrap actual tool execution time, use ``tool_span()``
        instead.  This method is kept for recording errors or post-hoc events.
        """
        if self._trace is None:
            return
        try:
            node = parent if parent is not None else self._trace
            child = node.span(
                name=f'tool:{tool}',
                input=inputs,
                metadata={'error': error} if error else {},
                level='ERROR' if error else 'DEFAULT',
            )
            child.end(output=output)
        except Exception as exc:
            logger.debug('Langfuse tool_call error: %s', exc)

    @contextmanager
    def tool_span(
        self,
        tool: str,
        inputs: dict,
        parent: Any | None = None,
    ) -> Generator[_ToolSpanHandle, None, None]:
        """Context manager that wraps a tool dispatch in a timed span.

        Usage::

            with tracer.tool_span("bash", {...}, parent=step_span) as ts:
                result = _dispatch_tool(...)
                ts.set_output(result)

        If the block raises, the span is recorded with ERROR level.
        """
        handle = _ToolSpanHandle()
        if self._trace is None:
            yield handle
            return
        child = None
        try:
            node = parent if parent is not None else self._trace
            child = node.span(name=f'tool:{tool}', input=inputs)
            yield handle
            child.end(output=handle.output)
        except Exception:
            if child:
                with suppress(Exception):
                    child.update(level='ERROR')
                    child.end()
            raise

    @contextmanager
    def span(
        self, name: str, metadata: dict | None = None
    ) -> Generator[Any, None, None]:
        """Context manager that wraps a block in a named Langfuse span.

        Yields the underlying span object so callers can pass it as *parent*
        to ``llm_call()`` / ``tool_call()`` for proper nesting.
        Yields ``None`` when tracing is disabled.
        """
        if self._trace is None:
            yield None
            return
        span = None
        try:
            span = self._trace.span(name=name, metadata=metadata or {})
            yield span
        finally:
            if span:
                with suppress(Exception):
                    span.end()

    def finish(self, status: str = 'completed', output: Any = None) -> None:
        """Finalise the trace and shut down the Langfuse client.

        Uses ``shutdown()`` instead of ``flush()`` to guarantee all queued
        events are fully delivered before the (ephemeral) process exits.
        """
        if self._trace is None:
            return
        try:
            self._trace.update(output=output, metadata={'final_status': status})
        except Exception as exc:
            logger.warning('Langfuse trace.update error: %s', exc)
        finally:
            if self._client:
                try:
                    self._client.shutdown()
                    logger.info('Langfuse client shut down — all events flushed')
                except Exception as exc:
                    logger.warning('Langfuse shutdown error: %s', exc)


# Factory


def get_tracer(
    task_id: str,
    input_data: dict | None = None,
) -> AgentTracer:
    return AgentTracer(task_id=task_id, input_data=input_data)
