"""Stable structural primitives for Excel workbook inspection.

This module handles the *mechanics* of reading Excel files — cell ranges,
sheet metadata, formula tracing, structural discovery.  It does NOT contain
domain-specific heuristics (fuzzy matching, subset-sum, etc.).

Importable by the agent via the ``python3`` tool::

    from excel_structure import sheet_names, cell_range, inspect_workbook

All functions accept a file path and return plain dicts/lists suitable for
JSON serialization.  External dependencies (``openpyxl``) are lazy-imported
inside each function so the module loads even when libraries are absent.
"""

from __future__ import annotations

import datetime
import re
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Cell-reference regex (shared by trace_formula and others)
# ---------------------------------------------------------------------------

_CELL_REF_RE = re.compile(
    r"(?:'[^']*'|[A-Za-z0-9_]+)?!?"  # optional sheet prefix
    r'\$?[A-Z]{1,3}\$?\d+'  # column + row
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _validate_path(path: str) -> Path:
    """Validate the file path exists and is a supported Excel format."""
    p = Path(path)
    if not p.exists():
        msg = f'File not found: {path}'
        raise FileNotFoundError(msg)
    if not p.is_file():
        msg = f'Path is not a file: {path}'
        raise ValueError(msg)
    suffix = p.suffix.lower()
    if suffix not in ('.xlsx', '.xlsm', '.xltx', '.xltm'):
        msg = (
            f'Unsupported file format: {suffix!r}. '
            f'openpyxl supports .xlsx, .xlsm, .xltx, .xltm only. '
            f'.xls (legacy Excel) is not supported.'
        )
        raise ValueError(msg)
    return p


def _sanitize_value(val: Any) -> Any:
    """Convert non-JSON-serializable values to serializable form."""
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.isoformat()
    if isinstance(val, datetime.time):
        return val.isoformat()
    if isinstance(val, datetime.timedelta):
        return str(val)
    if isinstance(val, bytes):
        return val.decode('utf-8', errors='replace')
    return val


def _sanitize_row(row: list[Any]) -> list[Any]:
    """Sanitize all values in a row for JSON serialization."""
    return [_sanitize_value(v) for v in row]


def _validate_sheet(wb: Any, sheet: str) -> Any:
    """Validate that the sheet exists and return it."""
    if sheet not in wb.sheetnames:
        available = ', '.join(wb.sheetnames)
        msg = f'Sheet {sheet!r} not found. Available sheets: {available}'
        raise KeyError(msg)
    return wb[sheet]


# ---------------------------------------------------------------------------
# Core primitives
# ---------------------------------------------------------------------------


def sheet_names(path: str) -> list[str]:
    """Return all sheet names in a workbook."""
    import openpyxl

    _validate_path(path)
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        return wb.sheetnames
    finally:
        wb.close()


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

    Date/time values are automatically converted to ISO-8601 strings for
    JSON serialization.
    """
    import openpyxl

    _validate_path(path)
    wb = openpyxl.load_workbook(path, read_only=True, data_only=data_only)
    try:
        ws = _validate_sheet(wb, sheet)
        rows: list[list[Any]] = []
        data = ws[range_str]
        # Single-cell lookup (e.g. "A1") returns a bare Cell object, not a
        # tuple-of-tuples.  Normalise to the 2-D iterable the caller expects.
        if not isinstance(data, tuple):
            rows = [[_sanitize_value(data.value)]]
        else:
            for row in data:
                # A single-column range (e.g. "A1:A5") yields bare Cell objects
                # per row instead of tuples — wrap them so iteration works.
                if not isinstance(row, tuple):
                    rows.append([_sanitize_value(row.value)])
                else:
                    rows.append(_sanitize_row([cell.value for cell in row]))
        return rows
    finally:
        wb.close()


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

    _validate_path(path)
    # Open once for formulas, once for values
    wb_formula = openpyxl.load_workbook(path, data_only=False)
    wb_value = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        ws_f = _validate_sheet(wb_formula, sheet)
        ws_v = _validate_sheet(wb_value, sheet)

        formula_val = ws_f[cell].value
        evaluated_val = _sanitize_value(ws_v[cell].value)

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
                    p_value = _sanitize_value(ws_v[clean].value)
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

        return result
    finally:
        wb_formula.close()
        wb_value.close()


# ---------------------------------------------------------------------------
# New structural primitives
# ---------------------------------------------------------------------------


def sheet_dimensions(path: str, sheet: str) -> dict:
    """Return structural metadata for a single sheet.

    Returns::

        {
            "min_row": 1, "max_row": 150,
            "min_col": 1, "max_col": 12,
            "merged_ranges": ["A1:C1", "B5:B8"],
            "hidden_rows": [3, 7],
            "hidden_cols": ["C", "F"]
        }
    """
    import openpyxl
    from openpyxl.utils import get_column_letter

    _validate_path(path)
    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        ws = _validate_sheet(wb, sheet)

        merged = [str(r) for r in ws.merged_cells.ranges]

        hidden_rows = [
            r for r in range(1, (ws.max_row or 0) + 1) if ws.row_dimensions[r].hidden
        ]
        hidden_cols = [
            get_column_letter(c)
            for c in range(1, (ws.max_column or 0) + 1)
            if ws.column_dimensions[get_column_letter(c)].hidden
        ]

        return {
            'min_row': ws.min_row,
            'max_row': ws.max_row,
            'min_col': ws.min_column,
            'max_col': ws.max_column,
            'merged_ranges': merged,
            'hidden_rows': hidden_rows,
            'hidden_cols': hidden_cols,
        }
    finally:
        wb.close()


def named_ranges(path: str) -> list[dict]:
    """List all defined names in the workbook.

    Returns::

        [
            {"name": "TaxableIncome", "sheet": "Summary", "range": "$D$15"},
            {"name": "PrintArea", "sheet": "Detail", "range": "$A$1:$F$50"},
        ]

    Names that do not resolve to a sheet destination (e.g. constants) include
    ``"value"`` instead of ``"sheet"`` and ``"range"``.
    """
    import openpyxl

    _validate_path(path)
    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        items: list[dict] = []
        for dn in wb.defined_names.values():
            destinations = list(dn.destinations)
            if destinations:
                for sheet_title, cell_range_str in destinations:
                    items.append(
                        {
                            'name': dn.name,
                            'sheet': sheet_title,
                            'range': cell_range_str,
                        }
                    )
            else:
                items.append(
                    {
                        'name': dn.name,
                        'value': str(dn.value),
                    }
                )
        return items
    finally:
        wb.close()


def cell_info(path: str, sheet: str, cell: str) -> dict:
    """Full metadata for a single cell.

    Returns::

        {
            "value": 12345.67,
            "formula": "=SUM(D5:D14)" or None,
            "number_format": "$#,##0.00",
            "is_merged": false,
            "merge_range": null or "A1:C1",
            "is_hidden_row": false,
            "is_hidden_col": false,
            "data_type": "n"
        }
    """
    import openpyxl
    from openpyxl.utils import get_column_letter

    _validate_path(path)
    wb_val = openpyxl.load_workbook(path, data_only=True)
    wb_formula = openpyxl.load_workbook(path, data_only=False)
    try:
        ws_v = _validate_sheet(wb_val, sheet)
        ws_f = _validate_sheet(wb_formula, sheet)

        c_v = ws_v[cell]
        c_f = ws_f[cell]

        formula_raw = c_f.value
        formula = (
            formula_raw
            if isinstance(formula_raw, str) and formula_raw.startswith('=')
            else None
        )

        # Check if cell is in a merged range
        merge_range = None
        is_merged = False
        for mr in ws_v.merged_cells.ranges:
            if cell in mr:
                is_merged = True
                merge_range = str(mr)
                break

        row_num = c_v.row
        col_letter = get_column_letter(c_v.column)

        return {
            'value': _sanitize_value(c_v.value),
            'formula': formula,
            'number_format': c_v.number_format,
            'is_merged': is_merged,
            'merge_range': merge_range,
            'is_hidden_row': ws_v.row_dimensions[row_num].hidden,
            'is_hidden_col': ws_v.column_dimensions[col_letter].hidden,
            'data_type': c_v.data_type,
        }
    finally:
        wb_val.close()
        wb_formula.close()


def search_value(
    path: str,
    sheet: str | None,
    pattern: str,
    *,
    max_results: int = 50,
) -> list[dict]:
    """Find cells whose string representation matches a regex *pattern*.

    If *sheet* is None, searches all sheets.

    Returns::

        [
            {"sheet": "Summary", "cell_ref": "D15", "value": 12345.67,
             "row": 15, "column_letter": "D"},
        ]
    """
    import openpyxl
    from openpyxl.utils import get_column_letter

    _validate_path(path)
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        regex = re.compile(pattern, re.IGNORECASE)

        target_sheets = [sheet] if sheet else wb.sheetnames
        results: list[dict] = []

        for sname in target_sheets:
            ws = _validate_sheet(wb, sname)
            for row in ws.iter_rows():
                for c in row:
                    if c.value is None:
                        continue
                    if regex.search(str(c.value)):
                        results.append(
                            {
                                'sheet': sname,
                                'cell_ref': f'{get_column_letter(c.column)}{c.row}',
                                'value': _sanitize_value(c.value),
                                'row': c.row,
                                'column_letter': get_column_letter(c.column),
                            }
                        )
                        if len(results) >= max_results:
                            return results
        return results
    finally:
        wb.close()


def inspect_workbook(path: str, *, sample_rows: int = 10) -> dict:
    """Schema discovery — map the entire workbook structure in one call.

    Returns a structural map the agent can reason about before deciding
    which ranges to read.  This replaces hardcoded assumptions about where
    data lives with runtime discovery.

    Returns::

        {
            "workbook": {
                "named_ranges": [...],
                "sheet_count": 3
            },
            "sheets": [
                {
                    "name": "Summary",
                    "dimensions": {"min_row": 1, "max_row": 50, ...},
                    "merged_ranges": ["A1:C1"],
                    "hidden_rows": [],
                    "hidden_cols": [],
                    "sample_data": [[val, val, ...], ...],
                    "header_candidates": [
                        {"row": 1, "cells": ["Name", "Amount", ...],
                         "non_empty_ratio": 0.85}
                    ]
                },
                ...
            ]
        }

    ``header_candidates`` are rows within the first 15 rows where more than
    50% of cells (within the used column range) are non-empty strings.
    """
    import openpyxl
    from openpyxl.utils import get_column_letter

    _validate_path(path)
    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        # Workbook-level metadata
        nr = []
        for dn in wb.defined_names.values():
            destinations = list(dn.destinations)
            if destinations:
                for sheet_title, cr in destinations:
                    nr.append({'name': dn.name, 'sheet': sheet_title, 'range': cr})
            else:
                nr.append({'name': dn.name, 'value': str(dn.value)})

        workbook_info: dict[str, Any] = {
            'named_ranges': nr,
            'sheet_count': len(wb.sheetnames),
        }

        # Per-sheet structural map
        sheets_info: list[dict] = []
        for sname in wb.sheetnames:
            ws = wb[sname]

            max_row = ws.max_row or 0
            max_col = ws.max_column or 0

            # Dimensions
            dims = {
                'min_row': ws.min_row,
                'max_row': max_row,
                'min_col': ws.min_column,
                'max_col': max_col,
            }

            # Merged ranges
            merged = [str(r) for r in ws.merged_cells.ranges]

            # Hidden rows/cols
            hidden_rows = [
                r for r in range(1, max_row + 1) if ws.row_dimensions[r].hidden
            ]
            hidden_cols = [
                get_column_letter(c)
                for c in range(1, max_col + 1)
                if ws.column_dimensions[get_column_letter(c)].hidden
            ]

            # Sample data: first N rows (sanitize for JSON)
            sample: list[list[Any]] = []
            for rows_read, row in enumerate(
                ws.iter_rows(
                    min_row=1,
                    max_row=min(sample_rows, max_row) if max_row else sample_rows,
                    values_only=True,
                )
            ):
                sample.append(_sanitize_row(list(row)))
                if rows_read + 1 >= sample_rows:
                    break

            # Header candidates: rows 1-15 where >50% of cells are non-empty strings
            header_scan_limit = min(15, max_row) if max_row else 0
            header_candidates: list[dict] = []
            for row_idx in range(1, header_scan_limit + 1):
                cells_in_row: list[str] = []
                non_empty = 0
                for col_idx in range(1, max_col + 1):
                    val = ws.cell(row=row_idx, column=col_idx).value
                    if val is not None and isinstance(val, str) and val.strip():
                        cells_in_row.append(val.strip())
                        non_empty += 1
                    else:
                        cells_in_row.append('' if val is None else str(val))
                        if val is not None:
                            non_empty += 1

                ratio = non_empty / max_col if max_col > 0 else 0.0
                # A header row has >50% non-empty cells AND most are strings
                string_count = sum(
                    1 for v in cells_in_row if v and not _is_numeric_str(v)
                )
                string_ratio = string_count / max_col if max_col > 0 else 0.0

                if ratio > 0.5 and string_ratio > 0.3:  # noqa: PLR2004
                    header_candidates.append(
                        {
                            'row': row_idx,
                            'cells': [c for c in cells_in_row if c],
                            'non_empty_ratio': round(ratio, 2),
                        }
                    )

            sheets_info.append(
                {
                    'name': sname,
                    'dimensions': dims,
                    'merged_ranges': merged,
                    'hidden_rows': hidden_rows,
                    'hidden_cols': hidden_cols,
                    'sample_data': sample,
                    'header_candidates': header_candidates,
                }
            )

        return {
            'workbook': workbook_info,
            'sheets': sheets_info,
        }
    finally:
        wb.close()


def _is_numeric_str(s: str) -> bool:
    """Check if a string looks like a number (for header detection)."""
    cleaned = s.replace(',', '').replace('$', '').replace('%', '').strip()
    if cleaned.startswith('(') and cleaned.endswith(')'):
        cleaned = cleaned[1:-1]
    try:
        float(cleaned)
    except (ValueError, TypeError):
        return False
    return True


# ---------------------------------------------------------------------------
# Anthropic tool schemas (exposed to the agent as standalone tools)
# ---------------------------------------------------------------------------


INSPECT_TOOL_SCHEMA: dict = {
    'name': 'excel_inspect',
    'description': (
        'Schema discovery for an Excel workbook (.xlsx). Returns: sheet names, '
        'dimensions, merged ranges, hidden rows/cols, named ranges, sample '
        'data (first N rows per sheet), and header row candidates. '
        'Call this FIRST before reading specific ranges — it gives you a '
        'structural map to reason about.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['path'],
        'properties': {
            'path': {
                'type': 'string',
                'description': 'Absolute path to the .xlsx file.',
            },
            'sample_rows': {
                'type': 'integer',
                'description': 'Number of rows to sample per sheet (default: 10).',
            },
        },
    },
}


READ_RANGE_TOOL_SCHEMA: dict = {
    'name': 'excel_read_range',
    'description': (
        'Read a rectangular cell range from an Excel sheet (.xlsx). Returns a '
        '2-D list of values. Use data_only=false to get formula strings '
        'instead of cached values.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['path', 'sheet', 'range_str'],
        'properties': {
            'path': {
                'type': 'string',
                'description': 'Absolute path to the .xlsx file.',
            },
            'sheet': {
                'type': 'string',
                'description': 'Sheet name.',
            },
            'range_str': {
                'type': 'string',
                'description': 'Cell range in A1 notation (e.g. "A1:D10", "B2:F20").',
            },
            'data_only': {
                'type': 'boolean',
                'description': (
                    'When true (default), formulas are replaced by their '
                    'cached values. Set to false to retrieve formula strings.'
                ),
            },
        },
    },
}
