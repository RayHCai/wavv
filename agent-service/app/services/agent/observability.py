from __future__ import annotations

import json as _json
import logging
import os
from collections.abc import Generator
from contextlib import contextmanager, suppress
from typing import Any

from detect_secrets.plugins.aws import AWSKeyDetector
from detect_secrets.plugins.basic_auth import BasicAuthDetector
from detect_secrets.plugins.jwt import JwtTokenDetector

logger = logging.getLogger(__name__)

_LANGFUSE_AVAILABLE = False
try:
    from langfuse import Langfuse  # type: ignore

    _LANGFUSE_AVAILABLE = True
except ImportError:
    pass

_client_singleton: Any | None = None
_init_attempted = False


def get_langfuse_client() -> Any | None:
    """Return a shared Langfuse client, or None if unavailable."""
    global _client_singleton, _init_attempted  # noqa: PLW0603

    if _init_attempted:
        return _client_singleton

    _init_attempted = True

    if not _LANGFUSE_AVAILABLE:
        logger.debug('langfuse package not installed — tracing disabled')
        return None

    try:
        root = logging.getLogger()
        handlers_before = list(root.handlers)

        _client_singleton = Langfuse(
            public_key=os.environ['LANGFUSE_PUBLIC_KEY'],
            secret_key=os.environ['LANGFUSE_SECRET_KEY'],
            host=os.getenv('LANGFUSE_HOST', 'https://us.cloud.langfuse.com'),
        )

        root.handlers = handlers_before
        for name in ('langfuse', 'langfuse.client', 'langfuse.task_manager'):
            logging.getLogger(name).propagate = False

        logger.info(
            'Langfuse client initialised | host=%s',
            os.getenv('LANGFUSE_HOST', 'https://us.cloud.langfuse.com'),
        )
    except Exception as exc:
        logger.warning('Langfuse client init failed (tracing disabled): %s', exc)

    return _client_singleton


# ---------------------------------------------------------------------------
# Anthropic → Langfuse usage conversion
# ---------------------------------------------------------------------------


def _to_langfuse_usage(usage: Any) -> dict[str, Any] | None:
    """Convert an Anthropic ``Usage`` object to a Langfuse-compatible dict."""
    if usage is None:
        return None
    result: dict[str, Any] = {
        'input': getattr(usage, 'input_tokens', 0),
        'output': getattr(usage, 'output_tokens', 0),
        'unit': 'TOKENS',
    }
    for attr in ('cache_creation_input_tokens', 'cache_read_input_tokens'):
        val = getattr(usage, attr, None)
        if val:
            result[attr] = val
    return result


# ---------------------------------------------------------------------------
# Credential sanitization (powered by detect-secrets)
# ---------------------------------------------------------------------------

_DETECTORS = [
    AWSKeyDetector(),
    BasicAuthDetector(),
    JwtTokenDetector(),
]


def _sanitize_string(text: str) -> str:
    """Scrub known credential patterns from a string using detect-secrets.

    ``BasePlugin.analyze_string`` yields raw secret-value strings (not
    ``PotentialSecret`` objects — that's ``analyze_line``).
    """
    for detector in _DETECTORS:
        for raw in detector.analyze_string(text):
            if raw and raw in text:
                label = detector.secret_type.upper().replace(' ', '_')
                text = text.replace(raw, f'[{label}_REDACTED]')
    return text


def _sanitize_value(value: Any) -> Any:
    """Recursively sanitize credentials from a value before it reaches Langfuse.

    Handles strings, dicts, lists, and Pydantic model dicts.
    """
    if isinstance(value, str):
        return _sanitize_string(value)
    if isinstance(value, dict):
        return {k: _sanitize_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_value(item) for item in value]
    # For other types, try string conversion and check for credentials
    try:
        text = _json.dumps(value, default=str)
        sanitized = _sanitize_string(text)
        if sanitized != text:
            return _json.loads(sanitized)
    except (TypeError, ValueError):
        pass
    return value


# Helpers


def _node(trace: Any, parent: Any) -> Any:
    """Return *parent* span if provided, otherwise the root trace."""
    return parent if parent is not None else trace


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
        usage: Any | None = None,
    ) -> None:
        """Record an LLM call as a Generation span.

        Pass *parent* (a span returned by the ``span()`` context manager) to
        nest the generation inside that span rather than at the trace level.

        *usage* should be the raw ``response.usage`` object from an Anthropic
        ``Message`` — it is converted to Langfuse format automatically.

        Uses a two-step pattern (create → end) so that Langfuse records both
        ``startTime`` and ``endTime`` explicitly, avoiding ``endTime: null``
        in traces caused by the single-call fire-and-forget pattern.
        """
        if self._trace is None:
            return
        try:
            node = _node(self._trace, parent)
            gen = node.generation(
                name=name,
                model=model,
                input=_sanitize_value(prompt),
                metadata=_sanitize_value(metadata) if metadata else {},
            )
            gen.end(
                output=_sanitize_value(response),
                usage=_to_langfuse_usage(usage),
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
            node = _node(self._trace, parent)
            child = node.span(
                name=f'tool:{tool}',
                input=_sanitize_value(inputs),
                metadata={'error': error} if error else {},
                level='ERROR' if error else 'DEFAULT',
            )
            child.end(output=_sanitize_value(output))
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
            node = _node(self._trace, parent)
            child = node.span(name=f'tool:{tool}', input=_sanitize_value(inputs))
            yield handle
        except Exception as exc:
            if child:
                with suppress(Exception):
                    child.update(level='ERROR')
                with suppress(Exception):
                    child.end(output={'error': str(exc)})
            raise
        else:
            # Tool dispatch succeeded — close the span.  Sanitization
            # failures must never propagate back to the caller.
            if child:
                try:
                    child.end(output=_sanitize_value(handle.output))
                except Exception:
                    logger.debug(
                        'Langfuse sanitization error on tool_span end', exc_info=True
                    )
                    with suppress(Exception):
                        child.end(output=handle.output)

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

    def event(
        self,
        name: str,
        metadata: dict | None = None,
        parent: Any | None = None,
    ) -> None:
        """Log a structured event to the trace (no duration).

        Used for observability checkpoints — execution step summaries,
        information needs status, budget snapshots, etc.
        """
        if self._trace is None:
            return
        try:
            node = _node(self._trace, parent)
            node.event(
                name=name, metadata=_sanitize_value(metadata) if metadata else {}
            )
        except Exception as exc:
            logger.debug('Langfuse event error: %s', exc)

    def flush(self) -> None:
        """Force-flush all pending Langfuse events to the server.

        Call this at lifecycle phase boundaries (after planning, execution,
        evaluation) to ensure spans and generations are fully transmitted
        before the next phase begins.  Without explicit flushes the
        Langfuse async queue may not deliver events before ``shutdown()``,
        causing spans with ``endTime: null`` or entirely missing spans
        in the trace.
        """
        if self._client is not None:
            try:
                self._client.flush()
            except Exception as exc:
                logger.debug('Langfuse flush error: %s', exc)

    def finish(
        self,
        status: str = 'completed',
        output: Any = None,
        metadata: dict | None = None,
    ) -> None:
        """Finalise the trace and shut down the Langfuse client.

        Uses ``shutdown()`` instead of ``flush()`` to guarantee all queued
        events are fully delivered before the (ephemeral) process exits.
        """
        if self._trace is None:
            return
        try:
            final_metadata = {'final_status': status}
            if metadata:
                final_metadata.update(metadata)
            self._trace.update(
                output=_sanitize_value(output),
                metadata=_sanitize_value(final_metadata),
            )
        except Exception as exc:
            logger.warning('Langfuse trace.update error: %s', exc)
        finally:
            if self._client:
                try:
                    self._client.flush()
                except Exception as exc:
                    logger.debug('Langfuse flush error on finish: %s', exc)


# Factory


def get_tracer(
    task_id: str,
    input_data: dict | None = None,
) -> AgentTracer:
    return AgentTracer(task_id=task_id, input_data=input_data)
