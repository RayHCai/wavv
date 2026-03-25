# Excel Management Skills

> **TLDR:** Capabilities for inspecting, tracing, extracting, generating, and reconciling data in Excel workbooks. Activate when the task involves spreadsheets, workpapers, numerical verification, cell-level analysis, workbook creation, or cross-document reconciliation.

## When to Activate

- Task references Excel files (.xlsx, .xls), workpapers, or spreadsheets
- Task requires verifying or tracing dollar amounts back to source cells
- Task involves reading tabular data, reconciling figures, or decomposing aggregated totals
- Context documents include downloaded Excel files
- Plan steps reference `file_excel`, `extract_excel_data`, or `python3` with openpyxl
- Task requires creating a new workbook, schedule, or template
- Task requires reconciling figures between two documents or schedules
- Task requires inserting or constructing formulas in a workbook

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Number Tracing | `tracing.md` | Verifying a dollar amount by tracing formulas and cell references |
| Table Understanding | `tables.md` | Navigating complex workbook layouts, multi-sheet structures, merged cells, hidden rows/columns, named ranges |
| General Manipulation | `manipulation.md` | Extracting, filtering, or transforming Excel data for analysis |
| Workpaper Generation | `generation.md` | Building new workbooks — compliance workpapers, reconciliation schedules, templates |
| Cross-Document Reconciliation | `reconciliation.md` | Verifying two schedules or documents tie (notice vs return, workpaper vs summary) |
| Formula Authoring | `formula_authoring.md` | Constructing correct Excel formulas (SUMIF, VLOOKUP, nested IF, dynamic ranges) |

## Core Principle

Always use the **pre-loaded `excel_toolkit`** functions instead of writing ad-hoc openpyxl scripts. They handle edge cases (merged cells, missing headers, type coercion) that raw scripts often miss.

```python
from excel_toolkit import (
    trace_formula,           # Trace formula precedent tree
    fuzzy_match_header,      # Fuzzy-match column headers
    extract_labeled_column,  # Extract labeled values from a column
    subset_sum_match,        # Find subset of items summing to target
    sheet_names,             # List all sheet names
    cell_range,              # Read a rectangular cell range
    extract_excel_data,      # Full extraction pipeline
)
```

## Excel Toolkit API Reference (pre-loaded — `from excel_toolkit import ...`)

These functions are importable in python3 scripts. Use the exact signatures below.

- `sheet_names(path: str) -> list[str]`
  List all sheet names in a workbook.

- `cell_range(path: str, sheet: str, range_str: str, *, data_only: bool = True) -> list[list[Any]]`
  Read a rectangular cell range (e.g. 'A1:D10') and return as 2-D list. Set data_only=False to retrieve formula strings instead of cached values.

- `trace_formula(path: str, sheet: str, cell: str) -> dict`
  Trace the formula tree of a cell. Returns {cell, formula, evaluated_value, precedents: [{cell, value, formula}]}.

- `fuzzy_match_header(path: str, sheet: str, target: str, *, threshold: float = 0.6, header_row: int | None = None) -> list[dict]`
  Find column headers that fuzzy-match *target*. Returns [{column_letter, column_index, header_text, similarity, header_row}] sorted by similarity descending.
  **header_row behaviour**: when omitted, scans row 1 first; if no matches are found, automatically scans rows 1-15 and returns matches from the first row that yields at least one hit — the `header_row` field in each result tells you which row was used. Pass an explicit integer (e.g. `header_row=8`) to scan only that row, which is useful when you already know the layout (e.g. state abbreviations in row 8, full names in row 9).

- `extract_labeled_column(path: str, sheet: str, column: str, *, label_column: str = 'A', start_row: int = 2, max_rows: int = 500) -> list[dict]`
  Extract all labeled values from *column* paired with labels from *label_column*. Returns [{row, label, value, cell_ref}]. Skips rows where both label and value are empty.

- `subset_sum_match(items: list[dict], target: float, *, tolerance: float = 1.0, value_key: str = 'value', max_items: int = 20) -> dict`
  Find a subset of items whose values sum to *target* within *tolerance*. Returns {matched: bool, subset, sum, difference, target}.

- `extract_excel_data(path: str, target_sheet: str | None = None, target_identifier: str | None = None, *, header_threshold: float = 0.5, label_column: str = 'A', start_row: int = 2, max_rows: int = 500) -> dict`
  Deterministic extraction pipeline: sheet discovery → fuzzy header matching → labeled column extraction. Returns {sheets_found, extractions: [{sheet, column_letter, header_text, similarity, data: [{row, label, value, cell_ref}], numeric_count}], has_numeric_data, error}. Use this for one-shot data extraction instead of writing multi-step python scripts.

## Excel Column Identification — Fallback Strategy

When `fuzzy_match_header` returns no matches for a column search:
1. Call `cell_range(path, sheet, "A1:AZ15")` to read the raw header area (rows 1-15, columns A through AZ).
2. Inspect the output to identify which row contains the actual column labels and what exact text they use (e.g. two-letter state abbreviations in row 8, full state names in row 9).
3. Retry `fuzzy_match_header` with the explicit `header_row` parameter set to the correct row number (e.g. `header_row=8`).

Do NOT give up after a single failed `fuzzy_match_header` call — the auto-scan covers common layouts, but a direct range read is the definitive way to discover non-standard header positions.

## Excel Extraction and Analysis Separation

When a step requires inspecting Excel files and then reasoning about the extracted data:
1. Plan an extraction step using python3 with the pre-loaded `excel_toolkit` module (trace_formula, fuzzy_match_header, extract_labeled_column, subset_sum_match, sheet_names, cell_range). These utilities handle edge cases that raw openpyxl scripts miss.
2. Plan a separate analysis step using spawn_sub_agent with a goal describing the analysis needed, passing the extraction output as inputs.

Do not combine extraction and reasoning in a single step.

## Document Handling for Excel Files

- **Understanding content** (summarizing, answering questions about a spreadsheet): Use MCP OCR / document-reading tools. These return text content quickly.
- **Manipulating or producing a file** (editing cells, generating a new Excel file, transforming structured data): First use `download_file` to retrieve the actual file, then use the local file tools (`file_excel_read`, `file_excel_write`) to operate on it directly. This preserves full structure and formatting — especially important for Excel spreadsheets with formulas, multiple sheets, or structured data.

## Excel Formula Quality Rule

Excel workbook numbers must use formulas/equations rather than hard-coded values where calculations are involved. Raw source data may be hard-coded, but any derived value must be a formula (e.g. =SUM, =A1*B1).
