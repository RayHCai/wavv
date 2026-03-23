"""Pre-built Excel inspection utilities.

Importable by the agent via the python3 tool::

    from excel_toolkit import trace_formula, fuzzy_match_header, ...

NOT a separate MCP tool — the LLM decides what to inspect, this module
handles *how*.  All functions accept a file path and return plain dicts/lists
suitable for JSON serialization.
"""

from __future__ import annotations

import re
from itertools import combinations
from typing import Any


def sheet_names(path: str) -> list[str]:
    """Return all sheet names in a workbook."""
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    names = wb.sheetnames
    wb.close()
    return names


def cell_range(
    path: str,
    sheet: str,
    range_str: str,
    *,
    data_only: bool = True,
) -> list[list[Any]]:
    """Read a rectangular cell range (e.g. ``'A1:D10'``) and return as 2-D list.

    When *data_only* is True (default), formulas are replaced by their cached
    values.  Set to False to retrieve formula strings.
    """
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=data_only)
    ws = wb[sheet]
    rows: list[list[Any]] = []
    for row in ws[range_str]:
        rows.append([cell.value for cell in row])
    wb.close()
    return rows


# ---------------------------------------------------------------------------
# Formula tracing
# ---------------------------------------------------------------------------

# Simple regex for cell references in Excel formulas (e.g. D15, $A$1, Sheet1!B2)
_CELL_REF_RE = re.compile(
    r"(?:'[^']*'|[A-Za-z0-9_]+)?!?"  # optional sheet prefix
    r'\$?[A-Z]{1,3}\$?\d+'  # column + row
)


def trace_formula(path: str, sheet: str, cell: str) -> dict:
    """Trace the formula tree of *cell*, returning precedent cells and values.

    Returns::

        {
            "cell": "D15",
            "formula": "=SUM(D5:D14)",
            "evaluated_value": 12345.67,
            "precedents": [
                {"cell": "D5", "value": 100, "formula": null},
                ...
            ]
        }

    When the cell contains a literal value (no formula), ``formula`` is None
    and ``precedents`` is empty.
    """
    import openpyxl

    # Open once for formulas, once for values
    wb_formula = openpyxl.load_workbook(path, data_only=False)
    wb_value = openpyxl.load_workbook(path, read_only=True, data_only=True)

    ws_f = wb_formula[sheet]
    ws_v = wb_value[sheet]

    formula_val = ws_f[cell].value
    evaluated_val = ws_v[cell].value

    result: dict[str, Any] = {
        'cell': cell,
        'formula': None,
        'evaluated_value': evaluated_val,
        'precedents': [],
    }

    if isinstance(formula_val, str) and formula_val.startswith('='):
        result['formula'] = formula_val

        # Extract precedent cell references
        refs = _CELL_REF_RE.findall(formula_val)
        precedents: list[dict] = []
        seen: set[str] = set()
        for ref in refs:
            # Strip sheet prefix and $ signs for lookup
            clean = ref.split('!')[-1].replace('$', '').upper()
            if clean in seen:
                continue
            seen.add(clean)
            try:
                p_formula = ws_f[clean].value
                p_value = ws_v[clean].value
                precedents.append(
                    {
                        'cell': clean,
                        'value': p_value,
                        'formula': p_formula
                        if isinstance(p_formula, str) and p_formula.startswith('=')
                        else None,
                    }
                )
            except (KeyError, ValueError):
                precedents.append(
                    {
                        'cell': clean,
                        'value': None,
                        'formula': None,
                    }
                )
        result['precedents'] = precedents

    wb_formula.close()
    wb_value.close()
    return result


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
        # Explicit row: scan only that row
        matches = _scan_row(header_row)
        wb.close()
        return matches

    # Auto-detect: try row 1 first, then scan rows 2-_HEADER_AUTO_SCAN_ROWS
    matches = _scan_row(1)
    if matches:
        wb.close()
        return matches

    for row_idx in range(2, _HEADER_AUTO_SCAN_ROWS + 1):
        matches = _scan_row(row_idx)
        if matches:
            wb.close()
            return matches

    wb.close()
    return []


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
        numeric_value = value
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

    wb.close()
    return items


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
    # Filter to numeric items only
    numeric_items = []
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


# ---------------------------------------------------------------------------
# Deterministic Excel extraction pipeline
# ---------------------------------------------------------------------------


def extract_excel_data(
    path: str,
    target_sheet: str | None = None,
    target_identifier: str | None = None,
    *,
    header_threshold: float = 0.5,
    label_column: str = 'A',
    start_row: int = 2,
    max_rows: int = 500,
) -> dict:
    """Deterministic extraction pipeline: sheet discovery → header matching → column extraction.

    Parameters
    ----------
    path:
        Path to the .xlsx file.
    target_sheet:
        Sheet name to target. If None or "all", processes all sheets.
    target_identifier:
        Fuzzy match term for column headers (e.g. "Connecticut", "CT").
        If None, extracts all columns with numeric data.
    header_threshold:
        Minimum similarity score for fuzzy header matching.
    label_column:
        Column letter containing row labels (default: "A").
    start_row:
        First data row (after headers).
    max_rows:
        Maximum rows to scan per column.

    Returns
    -------
    dict with keys:
        sheets_found: list[str]
        extractions: list[dict] — one per sheet/column match
            sheet, column_letter, header_text, similarity,
            data: [{row, label, value, cell_ref}], numeric_count
        has_numeric_data: bool
        error: str | None
    """
    result: dict[str, Any] = {
        'sheets_found': [],
        'extractions': [],
        'has_numeric_data': False,
        'error': None,
    }

    try:
        sheets = sheet_names(path)
        result['sheets_found'] = sheets
    except Exception as exc:
        result['error'] = f'Failed to read workbook: {exc}'
        return result

    # Resolve target sheets
    target_sheets = sheets
    if target_sheet and target_sheet.lower() != 'all':
        import difflib

        best_match = difflib.get_close_matches(target_sheet, sheets, n=1, cutoff=0.4)
        target_sheets = [best_match[0]] if best_match else [target_sheet]

    for sname in target_sheets:
        try:
            _extract_sheet_data(
                path,
                sname,
                result,
                target_identifier=target_identifier,
                header_threshold=header_threshold,
                label_column=label_column,
                start_row=start_row,
                max_rows=max_rows,
            )
        except Exception as exc:
            err = result.get('error') or ''
            result['error'] = f'{err}\nSheet {sname}: {exc}'.strip()

    return result


_MAX_SINGLE_LETTER_COLS = 26


def _extract_sheet_data(
    path: str,
    sname: str,
    result: dict[str, Any],
    *,
    target_identifier: str | None,
    header_threshold: float,
    label_column: str,
    start_row: int,
    max_rows: int,
) -> None:
    """Extract data from a single sheet into *result* (mutated in-place)."""
    if target_identifier:
        matches = fuzzy_match_header(
            path, sname, target_identifier, threshold=header_threshold
        )
        if not matches:
            return
        for match in matches[:3]:  # top 3 column matches
            col = match['column_letter']
            data = extract_labeled_column(
                path,
                sname,
                col,
                label_column=label_column,
                start_row=start_row,
                max_rows=max_rows,
            )
            numeric_count = sum(
                1 for item in data if isinstance(item.get('value'), int | float)
            )
            result['extractions'].append(
                {
                    'sheet': sname,
                    'column_letter': col,
                    'header_text': match['header_text'],
                    'similarity': match['similarity'],
                    'data': data,
                    'numeric_count': numeric_count,
                }
            )
            if numeric_count > 0:
                result['has_numeric_data'] = True
    else:
        # No target identifier — extract all columns with data
        headers = cell_range(path, sname, 'A1:AZ1')
        if not (headers and headers[0]):
            return
        for idx, header_val in enumerate(headers[0]):
            if header_val is None:
                continue
            col_letter = chr(ord('A') + idx) if idx < _MAX_SINGLE_LETTER_COLS else None
            if col_letter is None:
                continue
            data = extract_labeled_column(
                path,
                sname,
                col_letter,
                label_column=label_column,
                start_row=start_row,
                max_rows=max_rows,
            )
            numeric_count = sum(
                1 for item in data if isinstance(item.get('value'), int | float)
            )
            if numeric_count > 0:
                result['extractions'].append(
                    {
                        'sheet': sname,
                        'column_letter': col_letter,
                        'header_text': str(header_val),
                        'similarity': 1.0,
                        'data': data,
                        'numeric_count': numeric_count,
                    }
                )
                result['has_numeric_data'] = True


# ---------------------------------------------------------------------------
# Anthropic tool schema for extract_excel_data
# ---------------------------------------------------------------------------

EXTRACT_TOOL_SCHEMA: dict = {
    'name': 'extract_excel_data',
    'description': (
        'Deterministic Excel data extraction pipeline. Runs: sheet discovery → '
        'fuzzy header matching → labeled column extraction. Returns structured '
        'JSON with all extracted data including cell references and numeric values. '
        'Use this instead of writing custom python3 scripts for Excel extraction. '
        'The output always includes has_numeric_data (bool) and numeric_count per column.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['path'],
        'properties': {
            'path': {
                'type': 'string',
                'description': 'Absolute path to the .xlsx file.',
            },
            'target_sheet': {
                'type': 'string',
                'description': 'Sheet name to target. Omit or "all" to process all sheets.',
            },
            'target_identifier': {
                'type': 'string',
                'description': (
                    'Fuzzy match term for column headers (e.g. "Connecticut", "CT", '
                    '"State Additions"). The best-matching columns will be extracted.'
                ),
            },
            'label_column': {
                'type': 'string',
                'description': 'Column letter containing row labels (default: "A").',
            },
        },
    },
}
