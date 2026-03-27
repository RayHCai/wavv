"""Shared Haiku LLM call infrastructure for ingestion-time processing.

Centralizes all new Haiku calls (form detection, classification, dynamic alpha)
with batching, concurrency control, and graceful error handling.

This module is framework-agnostic — no Celery imports.
"""

import asyncio
import json
import re
from typing import Any

import anthropic
import structlog

from app.core.config import settings

logger = structlog.get_logger()

# Default concurrency limit for batch Haiku calls
_DEFAULT_CONCURRENCY = 5


async def call_haiku(
    prompt: str,
    system: str = '',
    max_tokens: int = 512,
    temperature: float = 0.0,
    model: str | None = None,
) -> str:
    """Make a single Haiku call and return the text response.

    Args:
        prompt: User message content
        system: Optional system prompt
        max_tokens: Max response tokens
        temperature: Sampling temperature
        model: Override model (defaults to FORM_DETECTION_MODEL)

    Returns:
        Raw text response from the model, or empty string on failure.
    """
    model = model or settings.FORM_DETECTION_MODEL
    try:
        async with anthropic.AsyncAnthropic(
            api_key=settings.ANTHROPIC_API_KEY,
        ) as client:
            kwargs: dict[str, Any] = {
                'model': model,
                'max_tokens': max_tokens,
                'temperature': temperature,
                'messages': [{'role': 'user', 'content': prompt}],
            }
            if system:
                kwargs['system'] = system
            response = await client.messages.create(**kwargs)
        return response.content[0].text
    except Exception:
        logger.warning('haiku_call_failed', prompt_preview=prompt[:80])
        return ''


async def call_haiku_batch(
    prompts: list[str],
    system: str = '',
    max_tokens: int = 512,
    temperature: float = 0.0,
    model: str | None = None,
    concurrency: int = _DEFAULT_CONCURRENCY,
) -> list[str]:
    """Make multiple Haiku calls with concurrency control.

    Args:
        prompts: List of user messages to send
        system: Shared system prompt for all calls
        max_tokens: Max response tokens per call
        temperature: Sampling temperature
        model: Override model
        concurrency: Max concurrent API calls

    Returns:
        List of text responses (empty string for individual failures).
        Order matches input prompts.
    """
    if not prompts:
        return []

    semaphore = asyncio.Semaphore(concurrency)

    async def _call(prompt: str) -> str:
        async with semaphore:
            return await call_haiku(
                prompt,
                system=system,
                max_tokens=max_tokens,
                temperature=temperature,
                model=model,
            )

    return await asyncio.gather(*[_call(p) for p in prompts])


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
