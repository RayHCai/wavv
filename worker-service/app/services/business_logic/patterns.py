"""Shared boilerplate regex patterns and constants.

Used by document_embedder.py (pre-chunking cleanup), metadata_extractor.py
(pre-LLM-extraction cleanup), chat_processor.py, form_splitter.py, and tasks.py.
"""

import re
from typing import Any

# ---------------------------------------------------------------------------
# Chunk level constants for the 3-level document hierarchy
# ---------------------------------------------------------------------------
CHUNK_LEVEL_DOCUMENT = 0  # Level 0: document metadata (not embedded)
CHUNK_LEVEL_SECTION = 1  # Level 1: section / form chunks
CHUNK_LEVEL_TEXT = 2  # Level 2: text chunks (primary retrieval units)

# ---------------------------------------------------------------------------
# Boilerplate patterns to strip before chunking or LLM extraction
# ---------------------------------------------------------------------------
BOILERPLATE_PATTERNS: list[re.Pattern] = [
    # CCH-style barcodes: form prefix + MMYY date + V## version + sequence
    # e.g. 1120CU1221V011062, CUMI1221V021062, ACU1221V031062
    re.compile(r'\b[A-Z0-9]*\d{4}V\d{2,}\d*\b'),
    # Thomson Reuters / GoSystem barcodes: XX-NNNN-XXXXXX
    re.compile(r'\b[A-Z]{2,4}-\d{4}-[A-Z0-9]{6,}\b'),
    # Generic long alphanumeric barcodes (20+ chars, no spaces)
    re.compile(r'(?:^|\s)[A-Z0-9]{20,}(?:\s|$)', re.MULTILINE),
    # Portal / website URLs
    re.compile(r'https?://\S+|portal\.\S+\.\S+/\S*', re.IGNORECASE),
    # Form revision codes: (Rev. 01/22), Rev. 2022
    re.compile(r'\(?\s*Rev\.?\s*\d{1,2}/\d{2,4}\s*\)?', re.IGNORECASE),
    # Page footers: "Page X of Y"
    re.compile(r'\bPage\s+\d+\s+of\s+\d+\b', re.IGNORECASE),
    # E-file confirmation stamps
    re.compile(
        r'\b(?:Electronically\s+Filed|E-?Filed)\s+\d{1,2}/\d{1,2}/\d{2,4}\b',
        re.IGNORECASE,
    ),
    # DRS / department watermarks
    re.compile(r'\bDO NOT FILE\b', re.IGNORECASE),
]

# ---------------------------------------------------------------------------
# Generalized structured content patterns
#
# Detects form structure across federal, state, and international filings.
# Used by _detect_content_type (classification) and _chunk_structured_content.
# ---------------------------------------------------------------------------
STRUCTURED_CONTENT_PATTERNS: list[re.Pattern] = [
    # Federal: Part I, Part IV
    re.compile(r'\bPart\s+[IVX]+\b', re.IGNORECASE),
    # Line items: Line 1, Line 5a
    re.compile(r'\bLine\s+\d+[a-z]?\b', re.IGNORECASE),
    # Schedules: Schedule A, Schedule K-1
    re.compile(r'\bSchedule\s+[A-Z](?:-\d+)?\b', re.IGNORECASE),
    # State forms: Section 1, Section 12
    re.compile(r'\bSection\s+\d+\b', re.IGNORECASE),
    # State forms: Item 1, Item 15
    re.compile(r'\bItem\s+\d+\b', re.IGNORECASE),
    # State forms / questionnaires: Question 1
    re.compile(r'\bQuestion\s+\d+\b', re.IGNORECASE),
    # International / Canadian: Box 14, Box 50
    re.compile(r'\bBox\s+\d+\b', re.IGNORECASE),
    # International: Field 1, Field 22
    re.compile(r'\bField\s+\d+\b', re.IGNORECASE),
    # International: Entry 1
    re.compile(r'\bEntry\s+\d+\b', re.IGNORECASE),
    # Generic numbered items: "1.", "2a.", "3)"
    re.compile(r'^\s*\d+[a-z]?[.)]\s', re.MULTILINE),
]

# Subset used for structured chunking split boundaries
STRUCTURED_SPLIT_PATTERN = re.compile(
    r'^(?=\s*(?:'
    r'Part\s+[IVX]+|Section\s+\d+|'
    r'Item\s+\d+|Question\s+\d+|Box\s+\d+|'
    r'PART\s+[IVX]+|SECTION\s+\d+|'
    r'ITEM\s+\d+|QUESTION\s+\d+|BOX\s+\d+'
    r'))',
    re.MULTILINE,
)


def extract_page_number(prov_list: list[dict[str, Any]]) -> int | None:
    """Extract page number from Docling provenance, checking both field names.

    Docling versions vary between ``page`` and ``page_no`` in provenance
    entries.  This helper normalises the lookup.
    """
    if not prov_list:
        return None
    prov = prov_list[0]
    return prov.get('page') or prov.get('page_no')


def _fix_mojibake(text: str) -> str:
    """Repair common UTF-8 double-encoding (mojibake) in text.

    When UTF-8 text is misread as Latin-1/Windows-1252 and then re-encoded
    as UTF-8, characters like § (U+00A7) appear as "Â§".  This function
    detects and reverses that transformation.
    """
    if 'Â' not in text and 'Ã' not in text:
        return text
    try:
        return text.encode('latin-1').decode('utf-8')
    except (UnicodeDecodeError, UnicodeEncodeError):
        return text


def strip_boilerplate(text: str) -> str:
    """Remove barcode strings, portal URLs, revision codes, and page footers.

    Uses regex patterns first, then optionally applies statistical line-level
    classification (Phase 3.2) when ENABLE_STATISTICAL_BOILERPLATE is on.
    Collapses resulting multi-space and empty lines.
    Also repairs UTF-8 mojibake (e.g. "Â§" → "§").
    """
    result = _fix_mojibake(text)
    for pattern in BOILERPLATE_PATTERNS:
        result = pattern.sub('', result)
    # Collapse resulting multi-space / empty lines
    result = re.sub(r'[ \t]{2,}', ' ', result)
    result = re.sub(r'\n\s*\n\s*\n+', '\n\n', result)
    result = result.strip()

    # Statistical boilerplate (Phase 3.2)
    from app.core.config import settings

    if settings.ENABLE_STATISTICAL_BOILERPLATE:
        from app.services.business_logic.boilerplate_classifier import (
            strip_boilerplate_statistical,
        )

        result = strip_boilerplate_statistical(result)

    return result
