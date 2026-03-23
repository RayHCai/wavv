"""Structured API reference for excel_toolkit functions.

Injected into planner and executor system prompts so the LLM knows exact
function signatures before writing any python3 code — eliminating runtime
introspection waste and signature misuse crashes.
"""

from __future__ import annotations

TOOLKIT_REFERENCE_BLOCK: str = (
    '## Excel Toolkit API Reference (pre-loaded — `from excel_toolkit import ...`)\n\n'
    'These functions are importable in python3 scripts. Use the exact signatures below.\n\n'
    '- `sheet_names(path: str) -> list[str]`\n'
    '  List all sheet names in a workbook.\n\n'
    '- `cell_range(path: str, sheet: str, range_str: str, *, data_only: bool = True) -> list[list[Any]]`\n'
    "  Read a rectangular cell range (e.g. 'A1:D10') and return as 2-D list. "
    'Set data_only=False to retrieve formula strings instead of cached values.\n\n'
    '- `trace_formula(path: str, sheet: str, cell: str) -> dict`\n'
    '  Trace the formula tree of a cell. Returns {cell, formula, evaluated_value, '
    'precedents: [{cell, value, formula}]}.\n\n'
    '- `fuzzy_match_header(path: str, sheet: str, target: str, *, threshold: float = 0.6, header_row: int | None = None) -> list[dict]`\n'
    '  Find column headers that fuzzy-match *target*. Returns [{column_letter, '
    'column_index, header_text, similarity, header_row}] sorted by similarity descending.\n'
    '  **header_row behaviour**: when omitted, scans row 1 first; if no matches are found, '
    'automatically scans rows 1-15 and returns matches from the first row that yields at '
    'least one hit — the `header_row` field in each result tells you which row was used. '
    'Pass an explicit integer (e.g. `header_row=8`) to scan only that row, which is useful '
    'when you already know the layout (e.g. state abbreviations in row 8, full names in row 9).\n\n'
    "- `extract_labeled_column(path: str, sheet: str, column: str, *, label_column: str = 'A', start_row: int = 2, max_rows: int = 500) -> list[dict]`\n"
    '  Extract all labeled values from *column* paired with labels from *label_column*. '
    'Returns [{row, label, value, cell_ref}]. Skips rows where both label and value are empty.\n\n'
    "- `subset_sum_match(items: list[dict], target: float, *, tolerance: float = 1.0, value_key: str = 'value', max_items: int = 20) -> dict`\n"
    '  Find a subset of items whose values sum to *target* within *tolerance*. '
    'Returns {matched: bool, subset, sum, difference, target}.\n\n'
    "- `extract_excel_data(path: str, target_sheet: str | None = None, target_identifier: str | None = None, *, header_threshold: float = 0.5, label_column: str = 'A', start_row: int = 2, max_rows: int = 500) -> dict`\n"
    '  Deterministic extraction pipeline: sheet discovery → fuzzy header matching → '
    'labeled column extraction. Returns {sheets_found, extractions: [{sheet, column_letter, '
    'header_text, similarity, data: [{row, label, value, cell_ref}], numeric_count}], '
    'has_numeric_data, error}. Use this for one-shot data extraction instead of writing '
    'multi-step python scripts.'
)
