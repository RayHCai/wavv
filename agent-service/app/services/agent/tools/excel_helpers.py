"""Domain-specific Excel helpers — fuzzy matching, subset-sum, labeled extraction.

These are **library functions only** — importable by the agent via ``python3``
but NOT exposed as standalone Anthropic tool schemas.  The agent composes
these selectively when the task warrants it, rather than relying on a
monolithic pipeline.

Import in agent scripts::

    from excel_helpers import subset_sum_match, fuzzy_match_header, extract_labeled_column

``subset_sum_match`` is the primary keep — combinatorial math the LLM cannot
do reliably.  ``fuzzy_match_header`` and ``extract_labeled_column`` are
convenience functions; the agent can also compose equivalent logic from
``excel_structure.cell_range`` reads + its own reasoning.
"""

from __future__ import annotations

import datetime
from typing import Any

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _sanitize_value(val: Any) -> Any:
    """Convert non-JSON-serializable values to serializable form."""
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.isoformat()
    if isinstance(val, datetime.time):
        return val.isoformat()
    if isinstance(val, datetime.timedelta):
        return str(val)
    return val


# ---------------------------------------------------------------------------
# Fuzzy header matching
# ---------------------------------------------------------------------------

_HEADER_AUTO_SCAN_ROWS = 15


def fuzzy_match_header(
    path: str,
    sheet: str,
    target: str,
    *,
    threshold: float = 0.6,
    header_row: int | None = None,
) -> list[dict]:
    """Find column headers that fuzzy-match *target*.

    When *header_row* is provided, scans only that row.
    When omitted, scans row 1 first; if no matches are found above *threshold*,
    automatically scans rows 1-15 and returns matches from the first row that
    produces at least one match.  Every result dict includes a ``header_row``
    key indicating which row was scanned.

    Returns a list sorted by similarity (descending)::

        [
            {"column_letter": "D", "header_text": "State Additions",
             "similarity": 0.85, "header_row": 1},
            ...
        ]
    """
    import difflib

    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[sheet]

        target_lower = target.lower()

        def _scan_row(row_idx: int) -> list[dict]:
            row_matches: list[dict] = []
            for cell in ws[row_idx]:
                if cell.value is None:
                    continue
                header_text = str(cell.value).strip()
                ratio = difflib.SequenceMatcher(
                    None, target_lower, header_text.lower()
                ).ratio()
                if ratio >= threshold:
                    row_matches.append(
                        {
                            'column_letter': cell.column_letter,
                            'column_index': cell.column,
                            'header_text': header_text,
                            'similarity': round(ratio, 3),
                            'header_row': row_idx,
                        }
                    )
            row_matches.sort(key=lambda m: m['similarity'], reverse=True)
            return row_matches

        if header_row is not None:
            return _scan_row(header_row)

        # Auto-detect: try row 1 first, then scan rows 2-_HEADER_AUTO_SCAN_ROWS
        matches = _scan_row(1)
        if matches:
            return matches

        for row_idx in range(2, _HEADER_AUTO_SCAN_ROWS + 1):
            matches = _scan_row(row_idx)
            if matches:
                return matches

        return []
    finally:
        wb.close()


# ---------------------------------------------------------------------------
# Labeled column extraction
# ---------------------------------------------------------------------------


def extract_labeled_column(
    path: str,
    sheet: str,
    column: str,
    *,
    label_column: str = 'A',
    start_row: int = 2,
    max_rows: int = 500,
) -> list[dict]:
    """Extract all labeled values from *column*, pairing with labels from *label_column*.

    Returns::

        [
            {"row": 5, "label": "State additions", "value": 12345, "cell_ref": "D5"},
            ...
        ]

    Skips rows where both label and value are empty.
    """
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[sheet]

        items: list[dict] = []
        for row_idx in range(start_row, start_row + max_rows):
            label_cell = ws[f'{label_column}{row_idx}']
            value_cell = ws[f'{column}{row_idx}']

            label = label_cell.value
            value = value_cell.value

            if label is None and value is None:
                continue

            # Coerce numeric values
            numeric_value = _sanitize_value(value)
            if isinstance(value, str):
                cleaned = value.replace(',', '').replace('$', '').strip()
                try:
                    numeric_value = float(cleaned)
                except (ValueError, TypeError):
                    numeric_value = value

            items.append(
                {
                    'row': row_idx,
                    'label': str(label).strip() if label is not None else '',
                    'value': numeric_value,
                    'cell_ref': f'{column}{row_idx}',
                }
            )

        return items
    finally:
        wb.close()


# ---------------------------------------------------------------------------
# Subset-sum matching
# ---------------------------------------------------------------------------


def subset_sum_match(
    items: list[dict],
    target: float,
    *,
    tolerance: float = 1.0,
    value_key: str = 'value',
    max_items: int = 20,
) -> dict:
    """Find a subset of *items* whose values sum to *target* within *tolerance*.

    *items* should be dicts with at least a numeric field named *value_key*.

    Algorithm:
    1. Try exact match against the full set.
    2. Iterate subsets by descending size.
    3. If no subset matches, return the closest match.

    Returns::

        {
            "matched": true,
            "subset": [...],
            "sum": 12345.67,
            "difference": 0.33,
            "target": 12345.0
        }
    """
    from itertools import combinations

    # Filter to numeric items only
    numeric_items: list[dict[str, Any]] = []
    for item in items:
        val = item.get(value_key)
        if isinstance(val, int | float):
            numeric_items.append(item)

    # Cap the number of items to avoid combinatorial explosion
    if len(numeric_items) > max_items:
        # Sort by absolute value descending and take the largest
        numeric_items.sort(key=lambda x: abs(x[value_key]), reverse=True)
        numeric_items = numeric_items[:max_items]

    # Check full set first
    full_sum = sum(item[value_key] for item in numeric_items)
    if abs(full_sum - target) <= tolerance:
        return {
            'matched': True,
            'subset': numeric_items,
            'sum': full_sum,
            'difference': round(full_sum - target, 2),
            'target': target,
        }

    # Try subsets by descending size
    best_subset: list[dict] = []
    best_diff = float('inf')

    for size in range(len(numeric_items) - 1, 0, -1):
        for combo in combinations(numeric_items, size):
            combo_sum = sum(item[value_key] for item in combo)
            diff = abs(combo_sum - target)
            if diff <= tolerance:
                return {
                    'matched': True,
                    'subset': list(combo),
                    'sum': combo_sum,
                    'difference': round(combo_sum - target, 2),
                    'target': target,
                }
            if diff < best_diff:
                best_diff = diff
                best_subset = list(combo)

    return {
        'matched': False,
        'subset': best_subset,
        'sum': sum(item[value_key] for item in best_subset) if best_subset else 0,
        'difference': round(best_diff, 2),
        'target': target,
    }
