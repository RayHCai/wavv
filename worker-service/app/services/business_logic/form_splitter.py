"""Form-boundary splitting for structured tax documents.

Splits a Docling document's text content at form/schedule boundaries
before hierarchical chunking. Each form/schedule becomes its own
Level 1 chunk, preventing Level 2 chunks from crossing form boundaries.
"""

import re
from dataclasses import dataclass, field
from typing import Any

import structlog

logger = structlog.get_logger()


@dataclass
class FormSegment:
    """A segment of a document corresponding to a form or schedule."""

    form_name: str
    content_items: list[dict[str, Any]] = field(default_factory=list)
    start_page: int | None = None
    end_page: int | None = None


# Boundary patterns that indicate the start of a new form/schedule.
# Order matters — more specific patterns first to avoid greedy matching.
FORM_BOUNDARY_PATTERNS: list[re.Pattern] = [
    # State-specific forms: "Form CT-1120CU", "Form CT-1120CU-NI"
    re.compile(
        r'\bForm\s+(CT-?\d+[A-Z]*(?:-[A-Z]+)*)\b',
        re.IGNORECASE,
    ),
    # Federal forms: "Form 1120", "Form 7004", "Form 1040-SR"
    re.compile(
        r'\bForm\s+(\d{4}[A-Z]?(?:-[A-Z]+)*)\b',
        re.IGNORECASE,
    ),
    # Schedule references: "Schedule A", "Schedule K-1"
    re.compile(
        r'\bSchedule\s+([A-Z](?:-\d+)?)\b',
        re.IGNORECASE,
    ),
]


def _detect_form_boundary(text: str) -> str | None:
    """Check if a text item marks a form/schedule boundary.

    Returns the form name if a boundary is detected, None otherwise.
    Only matches when the form reference appears at or near the start
    of the text (within first 200 chars), suggesting it's a form header
    rather than a passing reference.
    """
    # Only check the beginning of the text to avoid false positives
    # from form references in body text
    check_text = text[:200]

    for pattern in FORM_BOUNDARY_PATTERNS:
        match = pattern.search(check_text)
        if match:
            prefix = pattern.pattern.split('(')[0].replace(r'\b', '').replace('\\b', '')
            # Clean up regex metacharacters for display
            prefix = re.sub(r'\\[sS][\+\*]?', ' ', prefix).strip()
            form_id = match.group(1).upper()
            return f'{prefix}{form_id}'.strip()

    return None


def split_document_by_forms(
    texts: list[dict[str, Any]],
    tables: list[dict[str, Any]],
) -> list[FormSegment]:
    """Split Docling text/table items into form-boundary segments.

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
    # First pass: detect boundaries and assign text items to segments
    segments: list[FormSegment] = []
    current_segment: FormSegment | None = None

    for text_item in texts:
        text_content = text_item.get('text', '')
        text_type = text_item.get('type', 'text')
        prov_list = text_item.get('prov') or [{}]
        page_num = prov_list[0].get('page')

        # Check if this text item starts a new form/schedule
        form_name = _detect_form_boundary(text_content)

        if form_name:
            # Close current segment
            if current_segment is not None:
                segments.append(current_segment)

            # Start new segment
            current_segment = FormSegment(
                form_name=form_name,
                start_page=page_num,
            )
        elif current_segment is None:
            # Content before first form boundary
            current_segment = FormSegment(
                form_name='Introduction',
                start_page=page_num,
            )

        # Determine item type for downstream processing
        item_type = 'table' if text_type == 'table' else 'text'
        current_segment.content_items.append(
            {'type': item_type, 'content': text_content, 'page_number': page_num}
        )
        if page_num is not None:
            current_segment.end_page = page_num

    # Close final segment
    if current_segment is not None:
        segments.append(current_segment)

    # Assign tables to the appropriate segment based on page number
    for table_item in tables:
        table_text = table_item.get('text', '')
        if not table_text or not table_text.strip():
            continue

        prov_list = table_item.get('prov') or [{}]
        page_num = prov_list[0].get('page')

        # Find which segment this table belongs to by page number
        target_segment = _find_segment_for_page(segments, page_num)
        if target_segment:
            target_segment.content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )
        elif segments:
            # If we can't determine which segment, add to the last one
            segments[-1].content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )

    # Filter out empty segments
    segments = [s for s in segments if s.content_items]

    # If no boundaries detected (single segment with default name), return as-is
    if not segments:
        # No content at all
        return []

    logger.info(
        'document_split_by_forms',
        segment_count=len(segments),
        segment_names=[s.form_name for s in segments],
    )

    return segments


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
                page_num = prov_list[0].get('page')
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
                page_num = prov_list[0].get('page')
                segment.content_items.append(
                    {
                        'type': 'table',
                        'content': table_item.get('text', ''),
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
