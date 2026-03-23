# Excel Management Skills

> **TLDR:** Capabilities for inspecting, tracing, and extracting data from Excel workbooks. Activate when the task involves spreadsheets, workpapers, numerical verification, or cell-level analysis.

## When to Activate

- Task references Excel files (.xlsx, .xls), workpapers, or spreadsheets
- Task requires verifying or tracing dollar amounts back to source cells
- Task involves reading tabular data, reconciling figures, or decomposing aggregated totals
- Context documents include downloaded Excel files
- Plan steps reference `file_excel`, `extract_excel_data`, or `python3` with openpyxl

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Number Tracing | `tracing.md` | Verifying a dollar amount by tracing formulas and cell references |
| Table Understanding | `tables.md` | Navigating complex workbook layouts, multi-sheet structures, merged cells |
| General Manipulation | `manipulation.md` | Extracting, filtering, or transforming Excel data for analysis |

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
