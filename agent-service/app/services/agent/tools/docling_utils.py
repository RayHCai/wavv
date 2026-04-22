from __future__ import annotations

import json
import logging

logger = logging.getLogger(__name__)


def _collect_texts(node: dict | list) -> list[str]:
    """Recursively collect non-empty 'text' values from a nested structure."""
    texts: list[str] = []
    if isinstance(node, dict):
        val = node.get('text')
        if isinstance(val, str) and val.strip():
            texts.append(val.strip())
        for v in node.values():
            if isinstance(v, dict | list):
                texts.extend(_collect_texts(v))
    elif isinstance(node, list):
        for item in node:
            if isinstance(item, dict | list):
                texts.extend(_collect_texts(item))
    return texts


def is_docling_json(data: dict) -> bool:
    """Return True if *data* looks like a Docling document structure."""
    if not isinstance(data, dict):
        return False
    # Docling docs typically have schema_name/version + body with children
    has_schema = 'schema_name' in data or 'doc_schema' in data
    has_body = isinstance(data.get('body'), dict)
    has_furniture = 'furniture' in data or 'main-text' in data
    return (has_schema and has_body) or has_furniture


def extract_docling_text(data: dict | list) -> str:
    """
    Extract readable text content from a Docling JSON structure.

    Returns a newline-joined string of all ``"text"`` field values found
    anywhere in the document tree.  This is typically 10-50x smaller than
    the raw JSON while preserving all the content the LLM needs.
    """
    texts = _collect_texts(data)
    return '\n'.join(texts)


def try_extract_text_from_json_string(raw: str) -> str | None:
    """
    If *raw* looks like a JSON string containing a Docling document,
    parse it and return extracted text.  Returns ``None`` if *raw* is not
    Docling JSON.
    """
    stripped = raw.strip()
    if not stripped.startswith('{'):
        return None
    try:
        data = json.loads(stripped)
    except (json.JSONDecodeError, ValueError):
        return None
    if not is_docling_json(data):
        return None
    text = extract_docling_text(data)
    return text if text else None
