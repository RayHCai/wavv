from __future__ import annotations

import logging

from llm_guard.input_scanners import PromptInjection
from llm_guard.input_scanners.prompt_injection import MatchType

logger = logging.getLogger(__name__)

MAX_CONTEXT_FIELD_LENGTH = 4_096

_scanner = PromptInjection(threshold=0.9, match_type=MatchType.FULL)


class SanitizationError(ValueError):
    """Raised when input fails sanitization checks."""


def sanitize_text(text: str, field_name: str = 'input') -> str:
    """Check *text* for injection attempts and length limits.

    Returns the (unchanged) text on success, raises SanitizationError otherwise.
    """
    if len(text) > MAX_CONTEXT_FIELD_LENGTH:
        msg = (
            f"Field '{field_name}' exceeds maximum length "
            f'({len(text)} > {MAX_CONTEXT_FIELD_LENGTH})'
        )
        raise SanitizationError(msg)

    _sanitized_prompt, is_valid, risk_score = _scanner.scan(text)
    if not is_valid:
        logger.warning(
            'Prompt injection detected in field %r (risk_score=%.2f)',
            field_name,
            risk_score,
        )
        msg = (
            f"Field '{field_name}' flagged as potential prompt injection "
            f'(risk_score={risk_score:.2f})'
        )
        raise SanitizationError(msg)

    return text


def sanitize_context(context: dict) -> dict:
    """Recursively sanitize all string values in an input_context dict.

    Non-string values (numbers, booleans, nested dicts/lists) are passed through.
    """
    sanitized: dict = {}
    for key, value in context.items():
        if isinstance(value, str):
            sanitized[key] = sanitize_text(value, field_name=key)
        elif isinstance(value, dict):
            sanitized[key] = sanitize_context(value)
        elif isinstance(value, list):
            sanitized[key] = [
                sanitize_text(item, field_name=f'{key}[]')
                if isinstance(item, str)
                else item
                for item in value
            ]
        else:
            sanitized[key] = value
    return sanitized
