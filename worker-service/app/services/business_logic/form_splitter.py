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


def _extract_page_number(prov_list: list[dict[str, Any]]) -> int | None:
    """Extract page number from Docling provenance, checking both field names.

    Docling versions vary between ``page`` and ``page_no`` in provenance
    entries.  This helper normalises the lookup.
    """
    if not prov_list:
        return None
    prov = prov_list[0]
    return prov.get('page') or prov.get('page_no')


# Boundary patterns that indicate the start of a new form/schedule.
# Order matters — more specific patterns first to avoid greedy matching.
# \s* (not \s+) so concatenated OCR like "FormCT-1120CU" still matches.
FORM_BOUNDARY_PATTERNS: list[re.Pattern] = [
    # State-specific forms: "Form CT-1120CU", "Form CT-1120CU-NI"
    re.compile(
        r'\bForm\s*(CT-?\d+[A-Z]*(?:-[A-Z]+)*)\b',
        re.IGNORECASE,
    ),
    # Federal forms: "Form 1120", "Form 7004", "Form 1040-SR"
    re.compile(
        r'\bForm\s*(\d{4}[A-Z]?(?:-[A-Z]+)*)\b',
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
            form_name = f'{prefix}{form_id}'.strip()
            # Normalize: ensure space between "Form"/"Schedule" and the identifier
            return re.sub(r'(Form|Schedule)([A-Z0-9])', r'\1 \2', form_name)

    return None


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
        tbl_page = _extract_page_number(prov_list)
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
        page_num = _extract_page_number(prov_list)

        target_segment = _find_segment_for_page(segments, page_num)
        if target_segment:
            target_segment.content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )
        elif segments:
            segments[-1].content_items.append(
                {'type': 'table', 'content': table_text, 'page_number': page_num}
            )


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
    structured_table_pages = _build_structured_table_pages(tables)

    # Detect boundaries and assign text items to segments
    segments: list[FormSegment] = []
    current_segment: FormSegment | None = None

    for text_item in texts:
        text_content = text_item.get('text', '')
        text_type = text_item.get('type', 'text')
        prov_list = text_item.get('prov') or [{}]
        page_num = _extract_page_number(prov_list)

        form_name = _detect_form_boundary(text_content)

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

    segments = [s for s in segments if s.content_items]
    if not segments:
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
                page_num = _extract_page_number(prov_list)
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
                page_num = _extract_page_number(prov_list)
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
