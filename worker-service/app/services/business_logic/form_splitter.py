"""Form-boundary splitting for structured tax documents.

Splits a Docling document's text content at form/schedule boundaries
before hierarchical chunking. Each form/schedule becomes its own
Level 1 chunk, preventing Level 2 chunks from crossing form boundaries.

Two-pass detection strategy:
1. Fast regex pass with confidence scoring
2. Haiku LLM fallback for low-confidence or unmatched items
"""

import re
from dataclasses import dataclass, field
from typing import Any

import structlog

from app.core.config import settings
from app.services.business_logic.patterns import extract_page_number

_MAX_HEADER_TEXT_LENGTH = 200

logger = structlog.get_logger()


@dataclass
class FormSegment:
    """A segment of a document corresponding to a form or schedule."""

    form_name: str
    content_items: list[dict[str, Any]] = field(default_factory=list)
    start_page: int | None = None
    end_page: int | None = None


# ---------------------------------------------------------------------------
# Generalized boundary patterns
#
# Universal form pattern replaces the old state-specific (CT-) and federal
# patterns.  Matches any "Form" followed by an alphanumeric identifier:
#   CT-1120CU, FTB-100, NY-204, 1120, 1040-SR, etc.
# \s* (not \s+) so OCR-concatenated text like "FormCT-1120CU" still matches.
# ---------------------------------------------------------------------------
FORM_BOUNDARY_PATTERNS: list[re.Pattern] = [
    # Universal form pattern: "Form CT-1120CU", "Form 1120", "Form FTB-100"
    re.compile(
        r'\bForm\s*([A-Z]{0,3}-?\d{2,5}[A-Z]?(?:-[A-Z]+)*)\b',
        re.IGNORECASE,
    ),
    # Schedule references: "Schedule A", "Schedule K-1"
    re.compile(
        r'\bSchedule\s+([A-Z](?:-\d+)?)\b',
        re.IGNORECASE,
    ),
]

# Extended state-specific form patterns (lower priority, used after universal)
EXTENDED_FORM_PATTERNS: list[re.Pattern] = [
    # Louisiana: CIFT-620, CIFT-620EXT
    re.compile(r'\b(CIFT-\d+[A-Z]*)\b'),
    # Oregon: OR-20, OR-20-INC
    re.compile(r'\b(OR-\d+[A-Z]*(?:-[A-Z]+)*)\b'),
    # California FTB: FTB 100, FTB 568, FTB 3840
    re.compile(r'\b(FTB\s*\d{3,5}[A-Z]*)\b', re.IGNORECASE),
    # NYC: NYC-204, NYC-2A, NYC-UBT
    re.compile(r'\b(NYC-\d+[A-Z]*(?:-[A-Z]+)*)\b'),
    # Generic state-prefixed: XX-NNNN (2-letter state code + numeric)
    re.compile(r'\b([A-Z]{2}-\d{2,5}[A-Z]*(?:-[A-Z]+)*)\b'),
]


def _validate_form_name(form_name: str) -> float:
    """Return a confidence multiplier (0.0-1.0) for a candidate form name.

    Penalizes suspicious matches that are unlikely to be real form names.
    """
    if not form_name:
        return 0.0
    # Strip "Form " / "Schedule " prefix for validation
    stripped = re.sub(r'^(?:Form|Schedule)\s+', '', form_name, flags=re.IGNORECASE)
    # No numeric component → very unlikely a real form
    if not re.search(r'\d', stripped):
        return 0.3
    # Excessively long → probably not a form name
    if len(stripped) > 25:
        return 0.2
    # Looks like a year (e.g., "2023") → not a form
    if re.fullmatch(r'(?:19|20)\d{2}', stripped):
        return 0.1
    return 1.0


# ---------------------------------------------------------------------------
# Haiku form detection prompt
# ---------------------------------------------------------------------------
FORM_DETECTION_PROMPT = """\
Analyze this text from a tax document and determine if it marks the beginning \
of a new tax form, schedule, or attachment. The text may contain OCR errors \
(e.g., "Form 1 120" instead of "Form 1120", "Schedu1e K-1" instead of \
"Schedule K-1", "F0rm CT-1120CU" instead of "Form CT-1120CU").

Text:
---
{text_snippet}
---

If this text marks the start of a new form/schedule, return a JSON object:
{{"is_boundary": true, "form_name": "Form XXXX" or "Schedule X"}}

If not a form boundary, return:
{{"is_boundary": false, "form_name": null}}

Return ONLY the JSON object."""


def _detect_form_boundary_confidence(text: str) -> tuple[str | None, float]:
    """Check if a text item marks a form/schedule boundary with confidence.

    Returns:
        Tuple of (form_name, confidence).
        form_name is None if no match.
        Confidence scoring (base, before validation multiplier):
        - 1.0: Match in first 50 chars (clear header position)
        - 0.8: Match in first 100 chars
        - 0.5: Match in first 200 chars
        - 0.0: No match found

        Extended patterns get a 0.7x base confidence multiplier.
        All results are multiplied by _validate_form_name().
    """
    # Pass 1: Primary patterns (higher base confidence)
    for limit, confidence in [(50, 1.0), (100, 0.8), (200, 0.5)]:
        check_text = text[:limit]
        for pattern in FORM_BOUNDARY_PATTERNS:
            match = pattern.search(check_text)
            if match:
                prefix = (
                    pattern.pattern.split('(')[0].replace(r'\b', '').replace('\\b', '')
                )
                prefix = re.sub(r'\\[sS][\+\*]?', ' ', prefix).strip()
                form_id = match.group(1).upper()
                form_name = f'{prefix}{form_id}'.strip()
                form_name = re.sub(r'(Form|Schedule)([A-Z0-9])', r'\1 \2', form_name)
                validated_conf = confidence * _validate_form_name(form_name)
                if validated_conf > 0.0:
                    return form_name, validated_conf

    # Pass 2: Extended state-specific patterns (lower base confidence)
    for limit, confidence in [(50, 0.7), (100, 0.55), (200, 0.35)]:
        check_text = text[:limit]
        for pattern in EXTENDED_FORM_PATTERNS:
            match = pattern.search(check_text)
            if match:
                form_id = match.group(1).upper()
                # Normalize spacing: "FTB568" → "FTB 568"
                form_name = re.sub(r'(FTB)\s*(\d)', r'\1 \2', form_id)
                validated_conf = confidence * _validate_form_name(form_name)
                if validated_conf > 0.0:
                    return form_name, validated_conf

    return None, 0.0


def _detect_form_boundary(text: str) -> str | None:
    """Check if a text item marks a form/schedule boundary (sync, regex only).

    Returns the form name if a boundary is detected, None otherwise.
    Kept as sync fallback for when Haiku is disabled.
    """
    form_name, confidence = _detect_form_boundary_confidence(text)
    if confidence >= settings.FORM_DETECTION_CONFIDENCE_THRESHOLD:
        return form_name
    return None


async def _detect_form_boundaries_haiku(
    texts_with_indices: list[tuple[int, str]],
) -> dict[int, str]:
    """Batch-detect form boundaries via Haiku for low-confidence items.

    Args:
        texts_with_indices: List of (index, text_snippet) pairs

    Returns:
        Dict mapping text index → detected form name
    """
    from app.services.business_logic.haiku_helpers import (
        call_haiku_batch,
        parse_json_response,
    )

    if not texts_with_indices:
        return {}

    prompts = [
        FORM_DETECTION_PROMPT.format(text_snippet=text[:500])
        for _, text in texts_with_indices
    ]

    responses = await call_haiku_batch(
        prompts,
        max_tokens=settings.FORM_DETECTION_MAX_TOKENS,
        model=settings.FORM_DETECTION_MODEL,
        operation='form_boundary_detection',
        metadata={'candidate_count': len(texts_with_indices)},
    )

    results: dict[int, str] = {}
    for (idx, _), response in zip(texts_with_indices, responses, strict=False):
        if not response:
            continue
        try:
            parsed = parse_json_response(response)
            if not isinstance(parsed, dict):
                continue
            if parsed.get('is_boundary') and parsed.get('form_name'):
                form_name = str(parsed['form_name']).strip()
                form_name = re.sub(r'(Form|Schedule)([A-Z0-9])', r'\1 \2', form_name)
                results[idx] = form_name
        except Exception:
            logger.debug('haiku_form_detection_parse_failed', index=idx)

    return results


def _serialize_table_cells_to_markdown(table_item: dict[str, Any]) -> str:
    """Serialize Docling table cell data into a markdown table.

    Docling ``tables`` items may contain a ``data`` dict with
    ``table_cells`` — a list of cell objects carrying row/col indices,
    span info, and cell text.  When present, this function builds a
    grid and renders it as a markdown table.  Falls back to the flat
    ``text`` field when structured data is absent.
    """
    data = table_item.get('data') or {}
    cells = data.get('table_cells', [])

    if not cells:
        return table_item.get('text', '')

    # Determine grid dimensions
    max_row = 0
    max_col = 0
    for c in cells:
        end_r = (
            c.get('row', c.get('start_row_offset_idx', 0)) + c.get('row_span', 1) - 1
        )
        end_c = (
            c.get('col', c.get('start_col_offset_idx', 0)) + c.get('col_span', 1) - 1
        )
        max_row = max(max_row, end_r)
        max_col = max(max_col, end_c)

    # Build grid
    grid: list[list[str]] = [
        ['' for _ in range(max_col + 1)] for _ in range(max_row + 1)
    ]
    for c in cells:
        r = c.get('row', c.get('start_row_offset_idx', 0))
        col = c.get('col', c.get('start_col_offset_idx', 0))
        text = c.get('text', '').replace('|', '\\|').replace('\n', ' ').strip()
        if 0 <= r <= max_row and 0 <= col <= max_col:
            grid[r][col] = text

    if not grid:
        return table_item.get('text', '')

    lines: list[str] = []
    # Header row
    lines.append('| ' + ' | '.join(grid[0]) + ' |')
    lines.append('| ' + ' | '.join(['---'] * (max_col + 1)) + ' |')
    # Data rows
    for row in grid[1:]:
        lines.append('| ' + ' | '.join(row) + ' |')

    return '\n'.join(lines)


def _build_structured_table_pages(tables: list[dict[str, Any]]) -> set[int]:
    """Build set of pages that have structured table_cells.

    When a page has structured table_cells, the flat-text table from the
    texts array is redundant (labels only, no numbers) and should be
    reclassified as regular text to avoid competing with the real table.
    """
    pages: set[int] = set()
    for table_item in tables:
        prov_list = table_item.get('prov') or [{}]
        tbl_page = extract_page_number(prov_list)
        if tbl_page is not None:
            data = table_item.get('data') or {}
            if data.get('table_cells'):
                pages.add(tbl_page)
    return pages


def _classify_item_type(
    text_type: str,
    page_num: int | None,
    structured_table_pages: set[int],
) -> str:
    """Determine the downstream item type for a text item.

    If a structured table exists on this page (from the tables array),
    reclassify the flat-text table item as regular text so it becomes
    contextual content rather than a competing table chunk.
    """
    if text_type == 'table' and page_num not in structured_table_pages:
        return 'table'
    return 'text'


def _assign_tables_to_segments(
    tables: list[dict[str, Any]],
    segments: list[FormSegment],
) -> None:
    """Assign structured table items to appropriate segments by page number."""
    for table_item in tables:
        table_text = _serialize_table_cells_to_markdown(table_item)
        if not table_text or not table_text.strip():
            continue

        prov_list = table_item.get('prov') or [{}]
        page_num = extract_page_number(prov_list)

        target_segment = _find_segment_for_page(segments, page_num)
        if target_segment:
            target_segment.content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )
        elif segments:
            segments[-1].content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )


def _build_segments(
    texts: list[dict[str, Any]],
    tables: list[dict[str, Any]],
    boundary_decisions: dict[int, str],
) -> list[FormSegment]:
    """Build FormSegment list from pre-computed boundary decisions.

    Args:
        texts: Docling text items
        tables: Docling table items
        boundary_decisions: Map of text-item index → form name for boundaries

    Returns:
        List of FormSegment objects with tables assigned
    """
    structured_table_pages = _build_structured_table_pages(tables)
    segments: list[FormSegment] = []
    current_segment: FormSegment | None = None

    for i, text_item in enumerate(texts):
        text_content = text_item.get('text', '')
        text_type = text_item.get('type', 'text')
        prov_list = text_item.get('prov') or [{}]
        page_num = extract_page_number(prov_list)

        form_name = boundary_decisions.get(i)

        if form_name:
            if current_segment is not None:
                segments.append(current_segment)
            current_segment = FormSegment(
                form_name=form_name,
                start_page=page_num,
            )
        elif current_segment is None:
            current_segment = FormSegment(
                form_name='Introduction',
                start_page=page_num,
            )

        item_type = _classify_item_type(text_type, page_num, structured_table_pages)
        current_segment.content_items.append(
            {'type': item_type, 'content': text_content, 'page_number': page_num}
        )
        if page_num is not None:
            current_segment.end_page = page_num

    if current_segment is not None:
        segments.append(current_segment)

    _assign_tables_to_segments(tables, segments)

    return [s for s in segments if s.content_items]


def split_document_by_forms(
    texts: list[dict[str, Any]],
    tables: list[dict[str, Any]],
) -> list[FormSegment]:
    """Split Docling text/table items into form-boundary segments (sync).

    Scans text items for form boundary patterns. When a boundary is
    detected, the current segment is closed and a new one begins.
    Items before the first boundary go into an 'Introduction' segment.

    For documents with no detected boundaries, returns a single segment
    containing all content (preserving current behavior).

    Args:
        texts: List of text items from Docling JSON
        tables: List of table items from Docling JSON

    Returns:
        List of FormSegment objects, one per form/schedule
    """
    # Regex-only pass (sync fallback)
    boundary_decisions: dict[int, str] = {}
    for i, text_item in enumerate(texts):
        text_content = text_item.get('text', '')
        form_name = _detect_form_boundary(text_content)
        if form_name:
            boundary_decisions[i] = form_name

    segments = _build_segments(texts, tables, boundary_decisions)
    if not segments:
        return []

    logger.info(
        'document_split_by_forms',
        segment_count=len(segments),
        segment_names=[s.form_name for s in segments],
    )
    return segments


async def split_document_by_forms_enhanced(
    texts: list[dict[str, Any]],
    tables: list[dict[str, Any]],
) -> list[FormSegment]:
    """Split documents with two-pass detection: regex + Haiku fallback.

    Pass 1: Regex with confidence scoring on all text items.
    Pass 2: Batch Haiku call for items below confidence threshold.
    Pass 3: Merge results and build segments.

    Falls back to regex-only split_document_by_forms() if Haiku is
    disabled or all Haiku calls fail.

    Args:
        texts: List of text items from Docling JSON
        tables: List of table items from Docling JSON

    Returns:
        List of FormSegment objects, one per form/schedule
    """
    # Pass 1: Regex with confidence scoring
    boundary_decisions: dict[int, str] = {}
    low_confidence_items: list[tuple[int, str]] = []

    for i, text_item in enumerate(texts):
        text_content = text_item.get('text', '')
        form_name, confidence = _detect_form_boundary_confidence(text_content)

        if form_name and confidence >= settings.FORM_DETECTION_CONFIDENCE_THRESHOLD:
            boundary_decisions[i] = form_name
        elif confidence > 0.0 or (
            # No regex match — check if text looks like it could be a header
            # (short, near start of page, contains form-like keywords)
            len(text_content.strip()) < _MAX_HEADER_TEXT_LENGTH
            and re.search(
                r'\b(?:form|schedule|attachment|statement|exhibit)\b',
                text_content[:_MAX_HEADER_TEXT_LENGTH],
                re.IGNORECASE,
            )
        ):
            low_confidence_items.append((i, text_content))

    # Pass 2: Haiku fallback for low-confidence items
    if low_confidence_items and settings.ENABLE_HAIKU_FORM_DETECTION:
        try:
            haiku_results = await _detect_form_boundaries_haiku(low_confidence_items)
            boundary_decisions.update(haiku_results)
        except Exception:
            logger.warning('haiku_form_detection_batch_failed')

    # Pass 3: Zero-boundary sweep for long documents
    # If regex + Haiku found no boundaries in a document with many pages,
    # scan page transition points for form boundaries
    if (
        not boundary_decisions
        and settings.ENABLE_HAIKU_FORM_DETECTION
        and len(texts) > 20
    ):
        try:
            sweep_results = await _sweep_page_transitions_haiku(texts)
            boundary_decisions.update(sweep_results)
        except Exception:
            logger.warning('haiku_page_sweep_failed')

    # Pass 3b: Multi-document detection via content-type transitions
    # For long documents where no boundaries were found, detect where
    # content type changes (structured ↔ narrative) at page boundaries
    if (
        not boundary_decisions
        and settings.ENABLE_MULTI_DOC_DETECTION
        and len(texts) > 20
    ):
        transition_boundaries = _detect_content_type_transitions(texts)
        boundary_decisions.update(transition_boundaries)

    # Pass 4: Build segments
    segments = _build_segments(texts, tables, boundary_decisions)
    if not segments:
        return []

    logger.info(
        'document_split_by_forms_enhanced',
        segment_count=len(segments),
        segment_names=[s.form_name for s in segments],
        haiku_items=len(low_confidence_items),
    )
    return segments


async def _sweep_page_transitions_haiku(
    texts: list[dict[str, Any]],
) -> dict[int, str]:
    """Scan page-transition text items for form boundaries via Haiku.

    Triggered when regex found zero boundaries in a long document.
    Only scans the first text item on each new page, keeping Haiku
    call count proportional to page count (not text item count).

    Returns:
        Dict mapping text-item index → detected form name
    """
    # Find first text item per page transition
    transition_items: list[tuple[int, str]] = []
    prev_page: int | None = None

    for i, text_item in enumerate(texts):
        prov_list = text_item.get('prov') or [{}]
        page_num = extract_page_number(prov_list)
        if page_num is not None and page_num != prev_page:
            text_content = text_item.get('text', '')
            if text_content.strip() and len(text_content.strip()) < 500:
                transition_items.append((i, text_content))
            prev_page = page_num

    if not transition_items:
        return {}

    logger.info(
        'sweeping_page_transitions_for_boundaries',
        page_transitions=len(transition_items),
    )

    return await _detect_form_boundaries_haiku(transition_items)


def _detect_content_type_transitions(
    texts: list[dict[str, Any]],
) -> dict[int, str]:
    """Detect document boundaries by content-type transitions at page boundaries.

    For long PDFs where no form boundaries were found, this checks where
    content type changes (structured ↔ narrative) between consecutive pages.
    A transition suggests a different document section or a separate document
    within a multi-document PDF.

    Returns:
        Dict mapping text-item index → label for detected transitions
    """
    from app.services.business_logic.document_embedder import _detect_content_type

    # Classify content type per page
    page_texts: dict[int, list[str]] = {}
    page_first_item: dict[int, int] = {}

    for i, text_item in enumerate(texts):
        prov_list = text_item.get('prov') or [{}]
        page_num = extract_page_number(prov_list)
        if page_num is None:
            continue
        text_content = text_item.get('text', '')
        if not text_content.strip():
            continue
        if page_num not in page_texts:
            page_texts[page_num] = []
            page_first_item[page_num] = i
        page_texts[page_num].append(text_content)

    if len(page_texts) < 3:
        return {}

    # Classify each page
    page_types: dict[int, str] = {}
    for page_num, page_content in page_texts.items():
        merged = '\n'.join(page_content)
        content_type, _score = _detect_content_type(merged)
        page_types[page_num] = content_type

    # Find transitions
    boundaries: dict[int, str] = {}
    sorted_pages = sorted(page_types.keys())
    for j in range(1, len(sorted_pages)):
        prev_page = sorted_pages[j - 1]
        curr_page = sorted_pages[j]
        if page_types[prev_page] != page_types[curr_page]:
            # Content type changed — mark as potential document boundary
            item_idx = page_first_item.get(curr_page)
            if item_idx is not None:
                label = f'Section ({page_types[curr_page]})'
                boundaries[item_idx] = label

    if boundaries:
        logger.info(
            'content_type_transitions_detected',
            transitions=len(boundaries),
            pages=[
                sorted_pages[j]
                for j in range(1, len(sorted_pages))
                if page_types[sorted_pages[j - 1]] != page_types[sorted_pages[j]]
            ],
        )

    return boundaries


def _find_segment_for_page(
    segments: list[FormSegment],
    page_num: int | None,
) -> FormSegment | None:
    """Find which segment a page number belongs to."""
    if page_num is None or not segments:
        return None

    # Find the segment whose page range contains this page
    for segment in reversed(segments):
        if segment.start_page is not None and page_num >= segment.start_page:
            return segment

    return segments[0] if segments else None


def split_excel_by_sheets(
    docling_json: dict[str, Any],
) -> list[FormSegment]:
    """Split Excel Docling output by sheet boundaries.

    Each sheet becomes its own FormSegment with sheet_name as form_name.

    Args:
        docling_json: Docling JSON output for an Excel document

    Returns:
        List of FormSegment objects, one per sheet
    """
    metadata = docling_json.get('metadata', {})
    sheet_names = metadata.get('sheet_names', [])

    if not sheet_names:
        # Can't detect sheets — fall back to single segment
        texts = docling_json.get('texts', [])
        tables = docling_json.get('tables', [])
        return split_document_by_forms(texts, tables)

    # Group content by sheet
    segments: list[FormSegment] = []
    texts = docling_json.get('texts', [])
    tables = docling_json.get('tables', [])

    # Create a segment per sheet
    for sheet_name in sheet_names:
        segment = FormSegment(form_name=f'Sheet: {sheet_name}')

        # Filter text items belonging to this sheet
        for text_item in texts:
            item_sheet = text_item.get(
                'sheet', text_item.get('metadata', {}).get('sheet')
            )
            if item_sheet == sheet_name:
                prov_list = text_item.get('prov') or [{}]
                page_num = extract_page_number(prov_list)
                segment.content_items.append(
                    {
                        'type': 'text',
                        'content': text_item.get('text', ''),
                        'page_number': page_num,
                    }
                )

        # Filter table items belonging to this sheet
        for table_item in tables:
            item_sheet = table_item.get(
                'sheet', table_item.get('metadata', {}).get('sheet')
            )
            if item_sheet == sheet_name:
                prov_list = table_item.get('prov') or [{}]
                page_num = extract_page_number(prov_list)
                segment.content_items.append(
                    {
                        'type': 'table',
                        'content': _serialize_table_cells_to_markdown(table_item),
                        'page_number': page_num,
                    }
                )

        if segment.content_items:
            segments.append(segment)

    # If no items were assigned to sheets, fall back to form-based splitting
    if not segments:
        return split_document_by_forms(texts, tables)

    logger.info(
        'excel_split_by_sheets',
        segment_count=len(segments),
        sheet_names=[s.form_name for s in segments],
    )

    return segments
