"""Langfuse tracing infrastructure for LLM observability.

Provides:
- Lazy singleton initialization of the Langfuse v3 client
- Deterministic trace_id helpers (so Celery task fan-out shares one trace
  per document or per chat message even across worker processes)
- Context-manager helpers for the three top-level traces:
    * document_processing_trace
    * document_embedding_trace
    * chat_trace
- A `langfuse_generation` async context manager used by the LLM call
  helpers to emit a Langfuse `generation` for every Anthropic / VoyageAI
  call. When Langfuse is not configured, every helper degrades to a no-op
  so the rest of the pipeline keeps working.

This module is framework-agnostic — no Celery imports.
"""

from __future__ import annotations

from contextlib import asynccontextmanager, contextmanager, nullcontext, suppress
from typing import Any

import structlog

from app.core.config import settings

logger = structlog.get_logger()

# Mutable state container avoids `global` statements while keeping the
# module-level singleton semantics.
_state: dict[str, bool] = {'initialized': False, 'init_failed': False}


def _try_init() -> None:
    """Initialize the global Langfuse client once, idempotently."""
    if _state['initialized'] or _state['init_failed']:
        return
    if not settings.LANGFUSE_ENABLED:
        _state['init_failed'] = True
        return
    if not (settings.LANGFUSE_PUBLIC_KEY and settings.LANGFUSE_SECRET_KEY):
        logger.info('langfuse_disabled_missing_credentials')
        _state['init_failed'] = True
        return
    try:
        from langfuse import Langfuse  # type: ignore[import-not-found]

        Langfuse(
            public_key=settings.LANGFUSE_PUBLIC_KEY,
            secret_key=settings.LANGFUSE_SECRET_KEY,
            host=settings.LANGFUSE_BASE_URL,
            debug=settings.LANGFUSE_DEBUG,
        )
        _state['initialized'] = True
        logger.info('langfuse_initialized', host=settings.LANGFUSE_BASE_URL)
    except Exception as e:
        _state['init_failed'] = True
        logger.warning('langfuse_init_failed', error=str(e))


def get_langfuse() -> Any | None:
    """Return the global Langfuse client or None when disabled/unavailable."""
    _try_init()
    if not _state['initialized']:
        return None
    try:
        from langfuse import get_client  # type: ignore[import-not-found]

        return get_client()
    except Exception as e:
        logger.warning('langfuse_get_client_failed', error=str(e))
        return None


def trace_id_for(seed: str) -> str | None:
    """Return a deterministic W3C-compatible trace_id derived from seed.

    Used so that Celery tasks executing on different workers can attach
    their spans to a single Langfuse trace per document/message without
    explicitly passing the trace_id around.
    """
    client = get_langfuse()
    if client is None:
        return None
    try:
        return client.create_trace_id(seed=seed)
    except Exception as e:
        logger.warning('langfuse_trace_id_failed', seed=seed, error=str(e))
        return None


def flush() -> None:
    """Flush queued Langfuse events. Safe to call when disabled."""
    client = get_langfuse()
    if client is None:
        return
    try:
        client.flush()
    except Exception as e:
        logger.warning('langfuse_flush_failed', error=str(e))


# ---------------------------------------------------------------------------
# Top-level trace context managers
# ---------------------------------------------------------------------------


@contextmanager
def _root_trace(
    name: str,
    seed: str,
    input_payload: dict[str, Any] | None = None,
    metadata: dict[str, Any] | None = None,
    user_id: str | None = None,
    session_id: str | None = None,
):
    """Open (or join) a Langfuse trace as the current span.

    Multiple Celery tasks that compute the same `seed` will end up sharing
    a single Langfuse trace, even when running on different workers.
    """
    client = get_langfuse()
    if client is None:
        yield None
        return

    trace_id = trace_id_for(seed)
    if trace_id is None:
        yield None
        return

    try:
        span_cm = client.start_as_current_span(
            name=name,
            input=input_payload or {},
            trace_context={'trace_id': trace_id},
        )
    except Exception as e:
        logger.warning('langfuse_start_span_failed', name=name, error=str(e))
        yield None
        return

    try:
        with span_cm as span:
            try:
                client.update_current_trace(
                    name=name,
                    user_id=user_id,
                    session_id=session_id,
                    metadata=metadata or {},
                )
            except Exception as e:
                logger.debug('langfuse_update_trace_failed', name=name, error=str(e))
            yield span
    finally:
        flush()


@contextmanager
def document_processing_trace(
    document_id: str | None = None,
    document_key: str | None = None,
    **metadata: Any,
):
    """Trace for the Docling-based document processing pipeline.

    Joined by every Celery task involved in processing one document
    (orchestrator + GPU worker + chord batch tasks).
    """
    seed_value = document_id or document_key or 'unknown_document'
    seed = f'document_processing:{seed_value}'
    with _root_trace(
        name='document_processing',
        seed=seed,
        input_payload={
            'document_id': document_id,
            'document_key': document_key,
        },
        metadata={
            'document_id': document_id,
            'document_key': document_key,
            **metadata,
        },
    ) as span:
        yield span


@contextmanager
def document_embedding_trace(
    document_id: str,
    organization_id: str | None = None,
    **metadata: Any,
):
    """Trace for the document embedding/chunking pipeline.

    Joined by `embed_document_task` and every chord-fanned out
    `embed_chunk_batch_task`, so all metadata extraction, classification,
    form detection, KV extraction and VoyageAI embedding calls for a single
    document share one trace.
    """
    seed = f'document_embedding:{document_id}'
    with _root_trace(
        name='document_embedding',
        seed=seed,
        input_payload={
            'document_id': document_id,
            'organization_id': organization_id,
        },
        metadata={
            'document_id': document_id,
            'organization_id': organization_id,
            **metadata,
        },
    ) as span:
        yield span


@contextmanager
def chat_trace(
    message_id: str,
    conversation_id: str | None = None,
    user_id: str | None = None,
    organization_id: str | None = None,
    **metadata: Any,
):
    """Trace for one chat message's RAG pipeline.

    Wraps query analysis, query embedding, hybrid search, reranking,
    context assembly, and the Claude Sonnet response.
    """
    seed = f'chat:{message_id}'
    with _root_trace(
        name='chat_message',
        seed=seed,
        input_payload={
            'message_id': message_id,
            'conversation_id': conversation_id,
        },
        metadata={
            'message_id': message_id,
            'conversation_id': conversation_id,
            'organization_id': organization_id,
            **metadata,
        },
        user_id=user_id,
        session_id=conversation_id,
    ) as span:
        yield span


# ---------------------------------------------------------------------------
# Per-LLM-call helpers
# ---------------------------------------------------------------------------


@contextmanager
def langfuse_span(name: str, **input_payload: Any):
    """Open a non-LLM span (e.g. retrieval, reranking)."""
    client = get_langfuse()
    if client is None:
        yield None
        return
    try:
        cm = client.start_as_current_span(name=name, input=input_payload or {})
    except Exception as e:
        logger.debug('langfuse_span_start_failed', name=name, error=str(e))
        yield None
        return
    with cm as span:
        yield span


def update_current_span(
    output: Any | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    """Attach output / metadata to the currently active span."""
    client = get_langfuse()
    if client is None:
        return
    try:
        client.update_current_span(output=output, metadata=metadata or {})
    except Exception as e:
        logger.debug('langfuse_update_span_failed', error=str(e))


@asynccontextmanager
async def langfuse_generation(
    name: str,
    model: str,
    input_payload: Any,
    model_parameters: dict[str, Any] | None = None,
    metadata: dict[str, Any] | None = None,
):
    """Open a Langfuse `generation` for a single LLM call.

    Yields a small handle with `set_output(output, usage_details=...)` so
    the caller can record the model response after the API call completes.
    Falls back to a no-op handle when Langfuse is disabled.
    """

    class _Handle:
        __slots__ = ('_client', '_finalized', '_gen')

        def __init__(self, gen: Any, client: Any) -> None:
            self._gen = gen
            self._client = client
            self._finalized = False

        def set_output(
            self,
            output: Any,
            usage_details: dict[str, Any] | None = None,
            metadata: dict[str, Any] | None = None,
        ) -> None:
            if self._gen is None or self._finalized:
                return
            try:
                self._client.update_current_generation(
                    output=output,
                    usage_details=usage_details,
                    metadata=metadata or {},
                )
            except Exception as e:
                logger.debug(
                    'langfuse_update_generation_failed',
                    name=name,
                    error=str(e),
                )
            self._finalized = True

        def set_error(self, error: BaseException) -> None:
            if self._gen is None or self._finalized:
                return
            try:
                self._client.update_current_generation(
                    output={'error': str(error)},
                    level='ERROR',
                    status_message=str(error)[:500],
                )
            except Exception as e:
                logger.debug(
                    'langfuse_update_generation_error_failed',
                    name=name,
                    error=str(e),
                )
            self._finalized = True

    client = get_langfuse()
    if client is None:
        yield _Handle(gen=None, client=None)
        return

    try:
        cm = client.start_as_current_generation(
            name=name,
            model=model,
            input=input_payload,
            model_parameters=model_parameters or {},
            metadata=metadata or {},
        )
    except Exception as e:
        logger.debug('langfuse_generation_start_failed', name=name, error=str(e))
        yield _Handle(gen=None, client=None)
        return

    handle: _Handle | None = None
    try:
        with cm as gen:
            handle = _Handle(gen=gen, client=client)
            try:
                yield handle
            except BaseException as e:
                handle.set_error(e)
                raise
    finally:
        # Best-effort: ensure the generation is closed even if the caller
        # forgot to call set_output.
        if handle is not None and not handle._finalized:
            with suppress(Exception):
                client.update_current_generation(output=None)


# Convenience: a no-op context manager for callers that need to opt out
# without sprinkling `if client is None` everywhere.
def noop_cm():
    return nullcontext()
