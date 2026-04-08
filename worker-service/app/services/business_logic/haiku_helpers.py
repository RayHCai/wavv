"""Shared Haiku LLM call infrastructure for ingestion-time processing.

Centralizes all new Haiku calls (form detection, classification, dynamic alpha)
with batching, concurrency control, graceful error handling, and Langfuse
tracing.

This module is framework-agnostic — no Celery imports.
"""

import asyncio
import json
import re
from typing import Any

import anthropic
import structlog

from app.core.config import settings
from app.services.langfuse_client import langfuse_generation

logger = structlog.get_logger()

# Default concurrency limit for batch Haiku calls
_DEFAULT_CONCURRENCY = 5


async def call_haiku(
    prompt: str,
    system: str = '',
    max_tokens: int = 512,
    temperature: float = 0.0,
    model: str | None = None,
    operation: str = 'haiku_call',
    metadata: dict[str, Any] | None = None,
) -> str:
    """Make a single Haiku call and return the text response.

    Args:
        prompt: User message content
        system: Optional system prompt
        max_tokens: Max response tokens
        temperature: Sampling temperature
        model: Override model (defaults to FORM_DETECTION_MODEL)
        operation: Logical operation name used as the Langfuse generation
            name (e.g. "metadata_extraction", "form_boundary_detection")
        metadata: Optional dict of context attached to the Langfuse
            generation (e.g. document_id, chunk_id)

    Returns:
        Raw text response from the model, or empty string on failure.
    """
    model = model or settings.FORM_DETECTION_MODEL

    messages = [{'role': 'user', 'content': prompt}]
    input_payload: dict[str, Any] = {'messages': messages}
    if system:
        input_payload['system'] = system

    try:
        async with langfuse_generation(
            name=operation,
            model=model,
            input_payload=input_payload,
            model_parameters={
                'max_tokens': max_tokens,
                'temperature': temperature,
            },
            metadata=metadata,
        ) as gen:
            async with anthropic.AsyncAnthropic(
                api_key=settings.ANTHROPIC_API_KEY,
            ) as client:
                kwargs: dict[str, Any] = {
                    'model': model,
                    'max_tokens': max_tokens,
                    'temperature': temperature,
                    'messages': messages,
                }
                if system:
                    kwargs['system'] = system
                response = await client.messages.create(**kwargs)

            output_text = response.content[0].text if response.content else ''
            usage = getattr(response, 'usage', None)
            usage_details = None
            if usage is not None:
                usage_details = {
                    'input': getattr(usage, 'input_tokens', 0),
                    'output': getattr(usage, 'output_tokens', 0),
                }
            gen.set_output(output_text, usage_details=usage_details)
            return output_text
    except Exception as e:
        logger.warning(
            'haiku_call_failed',
            operation=operation,
            prompt_preview=prompt[:80],
            error=str(e),
        )
        return ''


async def call_haiku_batch(
    prompts: list[str],
    system: str = '',
    max_tokens: int = 512,
    temperature: float = 0.0,
    model: str | None = None,
    concurrency: int = _DEFAULT_CONCURRENCY,
    operation: str = 'haiku_batch_call',
    metadata: dict[str, Any] | None = None,
) -> list[str]:
    """Make multiple Haiku calls with concurrency control.

    Each call emits its own Langfuse generation under the same operation name.

    Args:
        prompts: List of user messages to send
        system: Shared system prompt for all calls
        max_tokens: Max response tokens per call
        temperature: Sampling temperature
        model: Override model
        concurrency: Max concurrent API calls
        operation: Logical operation name used as the Langfuse generation name
        metadata: Optional shared metadata attached to every generation

    Returns:
        List of text responses (empty string for individual failures).
        Order matches input prompts.
    """
    if not prompts:
        return []

    semaphore = asyncio.Semaphore(concurrency)

    async def _call(idx: int, prompt: str) -> str:
        per_call_metadata = dict(metadata or {})
        per_call_metadata['batch_index'] = idx
        per_call_metadata['batch_size'] = len(prompts)
        async with semaphore:
            return await call_haiku(
                prompt,
                system=system,
                max_tokens=max_tokens,
                temperature=temperature,
                model=model,
                operation=operation,
                metadata=per_call_metadata,
            )

    return await asyncio.gather(*[_call(i, p) for i, p in enumerate(prompts)])


def parse_json_response(text: str) -> dict[str, Any] | list[Any]:
    """Parse JSON from a Haiku response, stripping markdown code fences.

    Args:
        text: Raw model response text

    Returns:
        Parsed JSON as dict or list

    Raises:
        json.JSONDecodeError: If parsing fails after cleanup
    """
    cleaned = text.strip()
    if cleaned.startswith('```'):
        cleaned = re.sub(r'^```\w*\n?', '', cleaned)
        cleaned = re.sub(r'\n?```$', '', cleaned)
    return json.loads(cleaned.strip())
