"""Shared text-gathering utilities for Docling JSON processing."""

import tiktoken

from app.services.business_logic.patterns import strip_boilerplate

_ENCODING_CACHE: dict[str, tiktoken.Encoding] = {}


def get_tiktoken_encoding(name: str = 'cl100k_base') -> tiktoken.Encoding:
    """Return a cached tiktoken encoding instance."""
    if name not in _ENCODING_CACHE:
        _ENCODING_CACHE[name] = tiktoken.get_encoding(name)
    return _ENCODING_CACHE[name]


# Minimum remaining tokens to bother with partial text
MIN_PARTIAL_TOKENS = 50


def truncate_to_tokens(text: str, max_tokens: int, encoding) -> str:
    """Truncate text to fit within a token budget using word boundaries."""
    words = text.split()
    partial: list[str] = []
    partial_tokens = 0
    for word in words:
        word_tokens = len(encoding.encode(word + ' '))
        if partial_tokens + word_tokens > max_tokens:
            break
        partial.append(word)
        partial_tokens += word_tokens
    return ' '.join(partial)


def gather_docling_text(
    docling_json: dict,
    max_tokens: int = 2000,
    min_partial_tokens: int = MIN_PARTIAL_TOKENS,
) -> str:
    """Gather text from a Docling JSON output up to a token budget.

    Iterates over the 'texts' array, accumulating text items until the
    token budget is exhausted. Falls back to 'main_text' if 'texts' is
    empty. Applies boilerplate stripping to the result.

    Args:
        docling_json: Docling JSON output
        max_tokens: Token budget for sampling
        min_partial_tokens: Minimum remaining tokens to include partial text

    Returns:
        Cleaned text sample within the token budget
    """
    encoding = get_tiktoken_encoding()

    text_parts: list[str] = []
    total_tokens = 0

    for text_item in docling_json.get('texts', []):
        text = text_item.get('text', '')
        if not text.strip():
            continue
        tokens = len(encoding.encode(text))
        if total_tokens + tokens > max_tokens:
            remaining = max_tokens - total_tokens
            if remaining > min_partial_tokens:
                partial = truncate_to_tokens(text, remaining, encoding)
                if partial:
                    text_parts.append(partial)
            break
        text_parts.append(text)
        total_tokens += tokens

    # Fallback to main_text
    if not text_parts:
        main_text = docling_json.get('main_text', '')
        if main_text:
            tokens = len(encoding.encode(main_text))
            if tokens > max_tokens:
                text_parts.append(truncate_to_tokens(main_text, max_tokens, encoding))
            else:
                text_parts.append(main_text)

    raw = '\n\n'.join(text_parts)
    return strip_boilerplate(raw)
