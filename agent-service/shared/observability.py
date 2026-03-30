from __future__ import annotations

import logging
import os
from typing import Any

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
    """Return a shared ``Langfuse`` client, or ``None`` if unavailable."""
    global _client_singleton, _init_attempted  # noqa: PLW0603

    if _init_attempted:
        return _client_singleton

    _init_attempted = True

    if not _LANGFUSE_AVAILABLE:
        logger.debug('langfuse package not installed — tracing disabled')
        return None

    try:
        # Snapshot root handlers before Langfuse init so we can undo any
        # handlers the SDK adds (it attaches a StreamHandler to the root
        # logger, causing every log line to appear twice).
        root = logging.getLogger()
        handlers_before = list(root.handlers)

        _client_singleton = Langfuse(
            public_key=os.environ['LANGFUSE_PUBLIC_KEY'],
            secret_key=os.environ['LANGFUSE_SECRET_KEY'],
            host=os.getenv('LANGFUSE_HOST', 'https://us.cloud.langfuse.com'),
        )

        # Remove any handlers that the Langfuse SDK added to root.
        root.handlers = handlers_before
        # Prevent the SDK's own loggers from propagating to root as well
        # (guards against lazy handler additions on .trace()/.span()).
        for name in ('langfuse', 'langfuse.client', 'langfuse.task_manager'):
            logging.getLogger(name).propagate = False

        logger.info(
            'Langfuse client initialised | host=%s',
            os.getenv('LANGFUSE_HOST', 'https://us.cloud.langfuse.com'),
        )
    except Exception as exc:
        logger.warning('Langfuse client init failed (tracing disabled): %s', exc)

    return _client_singleton


def record_llm_generation(
    *,
    trace_name: str,
    generation_name: str,
    model: str,
    input: Any,
    output: Any,
    metadata: dict | None = None,
    usage: dict | None = None,
) -> None:
    """Record a standalone LLM generation on its own Langfuse trace.

    Designed for long-running processes (e.g. the FastAPI orchestrator) where
    each LLM call should be individually traced.  Uses ``flush()`` instead of
    ``shutdown()`` so the shared client stays alive.

    *usage* should be a Langfuse-compatible dict (e.g.
    ``{"input": N, "output": N, "unit": "TOKENS"}``).
    """
    client = get_langfuse_client()
    if client is None:
        return
    try:
        trace = client.trace(name=trace_name)
        trace.generation(
            name=generation_name,
            model=model,
            input=input,
            output=output,
            metadata=metadata or {},
            usage=usage,
        )
        client.flush()
    except Exception as exc:
        logger.debug('Langfuse record_llm_generation error: %s', exc)
