from __future__ import annotations

import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

_MAX_DOCLING_FILE_SIZE = 50 * 1024 * 1024  # 50 MB — skip larger files
_MAX_EXTRACTED_TEXT_LEN = 500_000  # 500K chars cap on extracted text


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


def extract_text_from_docling_file(file_path: str) -> str | None:
    """Read a Docling JSON file from disk and extract text content.

    Returns extracted text string, or ``None`` if the file is not Docling
    JSON, doesn't exist, exceeds the size safety limit, or extraction
    produces no text.  Memory-safe: checks file size before loading.
    """
    path = Path(file_path)
    if not path.exists() or not path.is_file():
        return None

    # Size guard
    file_size = path.stat().st_size
    if file_size > _MAX_DOCLING_FILE_SIZE:
        logger.warning(
            'Docling file too large for auto-extraction: %s (%d bytes)',
            file_path,
            file_size,
        )
        return None

    # Quick extension sniff — skip obvious non-JSON files
    if path.suffix.lower() not in ('.json', ''):
        return None

    try:
        raw = path.read_text(encoding='utf-8')
    except (OSError, UnicodeDecodeError):
        return None

    extracted = try_extract_text_from_json_string(raw)
    if extracted and len(extracted) > _MAX_EXTRACTED_TEXT_LEN:
        extracted = extracted[:_MAX_EXTRACTED_TEXT_LEN]
    return extracted
