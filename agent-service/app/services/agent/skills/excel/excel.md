# Excel

> **TLDR:** Inspect, navigate, extract, generate, and reconcile data in Excel workbooks. Compose extraction strategies from primitive tools — discover the workbook structure first, then read targeted ranges.

> **Supported formats:** `.xlsx`, `.xlsm`, `.xltx`, `.xltm` only (via openpyxl). Legacy `.xls` files are **not** supported — they must be converted to `.xlsx` first.

## When to Activate

- Task references Excel files (.xlsx, .xlsm), workbooks, or spreadsheets
- Task requires reading, extracting, or analyzing tabular data
- Task requires creating a new workbook, schedule, or report
- Task requires verifying or tracing amounts back to source cells
- Task requires reconciling figures across documents
- Task requires inserting or constructing formulas
- Context documents include downloaded Excel files

## Core Principle

**Discover first, extract second.** Do not assume where data lives — use `excel_inspect` to map the workbook structure, reason about the layout, then use `excel_read_range` to read specific areas. Compose your extraction strategy from primitive tools rather than relying on a single pipeline.

For domain-specific operations (fuzzy matching, subset-sum), use the `excel_helpers` library in `python3` scripts. The agent decides *what* to extract and *how* to interpret it; the tools handle the mechanics.

---

## Standalone Tools

These are callable as direct tool invocations (no python3 wrapper needed).

### `excel_inspect`

Schema discovery — map the entire workbook structure in one call.

**Parameters:** `path` (required), `sample_rows` (optional, default 10)

**Returns:**
```json
{
  "workbook": {
    "named_ranges": [{"name": "TaxableIncome", "sheet": "Summary", "range": "$D$15"}],
    "sheet_count": 3
  },
  "sheets": [
    {
      "name": "Summary",
      "dimensions": {"min_row": 1, "max_row": 150, "min_col": 1, "max_col": 12},
      "merged_ranges": ["A1:C1"],
      "hidden_rows": [3, 7],
      "hidden_cols": ["F"],
      "sample_data": [["Name", "Amount", ...], [...]],
      "header_candidates": [
        {"row": 1, "cells": ["Name", "Amount", "Total"], "non_empty_ratio": 0.85}
      ]
    }
  ]
}
```

### `excel_read_range`

Read a rectangular cell range from a sheet.

**Parameters:** `path` (required), `sheet` (required), `range_str` (required, e.g. `"A1:D10"`), `data_only` (optional, default true — set false for formula strings)

**Returns:** 2-D list of values: `[[val, val, ...], [val, val, ...], ...]`

---

## Library Helpers (via python3)

These are importable in `python3` scripts. Use when composing multi-step operations.

### From `excel_structure`

```python
from excel_structure import (
    sheet_names,        # sheet_names(path) -> list[str]
    cell_range,         # cell_range(path, sheet, range_str, *, data_only=True) -> list[list[Any]]
    trace_formula,      # trace_formula(path, sheet, cell) -> {cell, formula, evaluated_value, precedents}
    sheet_dimensions,   # sheet_dimensions(path, sheet) -> {min_row, max_row, ..., merged_ranges, hidden_rows, hidden_cols}
    named_ranges,       # named_ranges(path) -> [{name, sheet, range}]
    cell_info,          # cell_info(path, sheet, cell) -> {value, formula, number_format, is_merged, ...}
    search_value,       # search_value(path, sheet_or_None, pattern, *, max_results=50) -> [{sheet, cell_ref, value, ...}]
    inspect_workbook,   # inspect_workbook(path, *, sample_rows=10) -> full structural map
)
```

### From `excel_helpers`

```python
from excel_helpers import (
    subset_sum_match,       # subset_sum_match(items, target, *, tolerance=1.0) -> {matched, subset, sum, difference, target}
    fuzzy_match_header,     # fuzzy_match_header(path, sheet, target, *, threshold=0.6) -> [{column_letter, header_text, similarity}]
    extract_labeled_column, # extract_labeled_column(path, sheet, column, *, label_column='A', start_row=2) -> [{row, label, value, cell_ref}]
)
```

**Note:** `fuzzy_match_header` uses `difflib.SequenceMatcher` which works for simple string similarity but lacks domain understanding. For tax-specific terminology, prefer reading headers directly via `excel_read_range` and reasoning about column selection yourself.

---

## Schema Discovery

**Always start here.** Before extracting any data, build a structural map of the workbook.

### Pattern

1. Call `excel_inspect` on the file
2. Review the structural map:
   - Which sheets exist? What are their dimensions?
   - Where are the header rows? (check `header_candidates`)
   - Are there merged cells, hidden rows/cols, named ranges?
   - What does the sample data look like?
3. Identify relevant sheets and data regions
4. Call `excel_read_range` for specific areas of interest
5. Reason about the layout, then compose extraction logic

### Example

```
# Step 1: Discover
Tool call: excel_inspect
  path: "/tmp/workbook.xlsx"
  sample_rows: 15

# Step 2: Review the map
# → 3 sheets: "Summary", "Detail", "Adjustments"
# → Summary has headers in row 3 (header_candidates shows row 3 with 0.9 ratio)
# → Detail has 150 rows, merged cells in A1:C1

# Step 3: Read targeted ranges
Tool call: excel_read_range
  path: "/tmp/workbook.xlsx"
  sheet: "Summary"
  range_str: "A3:F3"    # Read just the header row

# → Headers: ["Entity", "Federal", "State", "Local", "Total", "Notes"]

Tool call: excel_read_range
  path: "/tmp/workbook.xlsx"
  sheet: "Summary"
  range_str: "A4:F50"   # Read the data below headers
```

### Layout Patterns to Identify

| Pattern | Signal |
|---------|--------|
| Column-per-entity | Entity names/codes in header row |
| Row-per-entity | Entity names in column A, metrics in header |
| Nested headers | Multi-row headers with merged cells |
| Summary + detail | Summary sheet referencing detail sheets via formulas |

---

## Reading & Navigation

### Reading Specific Ranges

```
Tool call: excel_read_range
  path: "/tmp/workbook.xlsx"
  sheet: "Sheet1"
  range_str: "B2:F20"
  data_only: true        # cached values (default)

Tool call: excel_read_range
  path: "/tmp/workbook.xlsx"
  sheet: "Sheet1"
  range_str: "B2:F20"
  data_only: false       # formula strings
```

### Cross-Sheet Comparison

```python
from excel_structure import cell_range, trace_formula

summary_val = cell_range(path, "Summary", "D15")[0][0]
trace = trace_formula(path, "Summary", "D15")
# trace["formula"] shows the source reference (e.g. =Detail!D45)
# trace["precedents"] shows the source cells with values

detail_val = cell_range(path, "Detail", "D45")[0][0]
assert abs(summary_val - detail_val) < 0.01
```

### Searching for Values

```python
from excel_structure import search_value

# Find all cells containing "Connecticut" across all sheets
matches = search_value(path, None, r"Connecticut")
# → [{sheet: "Detail", cell_ref: "A15", value: "Connecticut", ...}]
```

### Filtering Extracted Data

```python
from excel_structure import cell_range

# Read a data region and filter in Python
data = cell_range(path, "Detail", "A2:F100")
# Filter rows where column D (index 3) has a numeric value
numeric_rows = [row for row in data if isinstance(row[3], (int, float)) and row[3] != 0]
```

---

## Edge Cases

### Hidden Rows and Columns

Hidden rows/columns still contain data and formulas that may be critical.

- `excel_read_range` and `cell_range()` read ALL cells including hidden ones
- `excel_inspect` reports `hidden_rows` and `hidden_cols` per sheet
- Note which data came from hidden rows/columns when reporting results

### Merged Cells

The value lives in the top-left cell of the merge range — adjacent cells read as `None`.

- `excel_inspect` reports `merged_ranges` per sheet
- Use `cell_info()` to check if a specific cell is merged and get the merge range

### Named Ranges

- `excel_inspect` reports all named ranges at the workbook level
- `trace_formula()` resolves named range references automatically
- Search named ranges first when looking for a specific value

```python
from excel_structure import named_ranges

names = named_ranges(path)
# → [{"name": "TaxableIncome", "sheet": "Summary", "range": "$D$15"}, ...]
```

### Data Validation Dropdowns

```python
from openpyxl import load_workbook
wb = load_workbook(path)
ws = wb[sheet]
for dv in ws.data_validations.dataValidation:
    print(f"Cells: {dv.sqref}, Type: {dv.type}, Values: {dv.formula1}")
```

- Dropdown selections affect which formulas activate — read the selected value before interpreting dependent cells

### Print Area

- Data outside the print area is still valid; use the full column range via `ws.max_column`, not just the print area

---

## Writing & Generation

### Workflow

1. **Define structure** — list sheets, choose orientation, identify sheet dependencies. Record in scratch pad.
2. **Set up headers and labels** — write header rows, establish label column, apply column widths, freeze panes.
3. **Populate data cells** — insert values from evidence. Raw source data may be hard-coded.
4. **Insert formulas** — all derived values MUST be formulas, not hard-coded numbers.
5. **Multi-sheet assembly** — build detail sheets first; summary sheets reference them.
6. **Apply formatting** — number formats, conditional formatting, print area, frozen panes.
7. **Validate** — read back key cells with `excel_read_range` (data_only true), cross-foot totals, compare against evidence.

### Column Width Guidelines

| Content type | Width (characters) |
|--------------|--------------------|
| Labels | 30–40 |
| Dollar amounts | 15–20 |
| Percentages | 10–12 |

### Number Formatting

| Type | Format |
|------|--------|
| Currency | `$#,##0.00` |
| Negative currency | `($#,##0.00)` |
| Percentage | `0.00%` |
| Date | `MM/DD/YYYY` |

---

## Formula Authoring

### Summation

| Pattern | Use When |
|---------|----------|
| `=SUM(B2:B50)` | Simple column total |
| `=SUMIF(A2:A50,"criteria",B2:B50)` | Single-criteria sum |
| `=SUMIFS(C2:C50,A2:A50,"criteria",B2:B50,">0")` | Multi-criteria sum |
| `=SUBTOTAL(109,B2:B50)` | Sum ignoring hidden rows |

### Lookup

| Pattern | Use When |
|---------|----------|
| `=VLOOKUP(A2,Sheet2!A:C,3,FALSE)` | Simple vertical lookup |
| `=INDEX(C2:C50,MATCH(A2,A2:A50,0))` | Flexible lookup (preferred) |
| `=XLOOKUP(A2,Sheet2!A:A,Sheet2!C:C,"Not Found")` | Modern lookup with default |

VLOOKUP pitfalls: always use `FALSE` (exact match); can only look right; col_index_num breaks if columns are inserted. Prefer INDEX/MATCH.

### Conditional

| Pattern | Use When |
|---------|----------|
| `=IF(B2>0,B2*0.21,0)` | Simple branch |
| `=IFERROR(B2/C2,0)` | Error-safe division |
| `=IFS(A2="X",val1,A2="Y",val2,TRUE,0)` | Multiple conditions (cleaner than nested IF) |

For nested IFs deeper than 3 levels, refactor to a lookup table + INDEX/MATCH.

### Dynamic Ranges

| Pattern | Use When |
|---------|----------|
| `=SUM(OFFSET(B1,1,0,COUNTA(A:A)-1,1))` | Variable-length data |
| `Table1[Amount]` | Structured reference (Excel Table) |
| Named range | Key values referenced across sheets |

### Formula Validation

After writing any formula:

1. **Write** the formula using `openpyxl` in a `python3` script (assign formula strings like `ws['D15'] = '=SUM(D5:D14)'`, then `wb.save(path)`). Note: `file_excel_write` writes rows from dicts — use `python3` + `openpyxl` directly for cell-level formula placement.
2. **Read back** the evaluated value with `excel_read_range` (data_only true). Note: cached values only update after the workbook is opened and saved in Excel; `data_only=true` reads the last-cached value.
3. **Cross-check** against the expected value from evidence
4. **Test edge cases** — zero values (no `#DIV/0!`), negative values (sign correct), missing references

### Common Errors

| Error | Cause | Prevention |
|-------|-------|------------|
| `#REF!` | Deleted or moved reference | Use named ranges; verify before writing |
| `#VALUE!` | Type mismatch | Use `VALUE()` to coerce; check source types |
| `#DIV/0!` | Denominator is zero | Wrap with `IFERROR` or guard with `IF` |
| Circular reference | Cell references itself | Trace precedent chain before writing |
| Off-by-one range | Range doesn't cover all data | Verify bounds against actual data extent |
| Stale cache | `data_only=true` reads last-saved values | Re-save after writing formulas |

---

## Number Tracing

When a task requires proving where a number comes from:

1. **Discover** — call `excel_inspect` to map the workbook structure
2. **Identify the target area** — review headers and sample data; determine which sheet and column contains the entity's data
3. **Read the data region** — use `excel_read_range` for the relevant rows/columns
4. **Trace formulas** — use `trace_formula()` to follow the precedent chain for computed cells
5. **Verify with subset-sum** — if a total needs to be decomposed, use `subset_sum_match()` to find which line items compose it
6. **Record cell references** — document each component with cell ref, value, and label in the scratch pad

Cap formula tracing to 3 levels of precedent depth to avoid infinite recursion on circular references.

---

## Cross-Document Reconciliation

When verifying that two documents or schedules tie:

### Setup

1. **Define Side A** (expected) and **Side B** (actual) — identify source document, sheet, and cell range for each
2. **Discover both workbooks** — call `excel_inspect` on each to understand their structures
3. **Normalize** both sides to a common representation before comparing

### Normalization

Handle sign conventions:

```python
import re

def normalize_amount(val):
    if val is None or val in ('', '—', '-'):
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip()
    if s.startswith('(') and s.endswith(')'):
        s = '-' + s[1:-1]
    if s.upper().endswith('CR'):
        s = '-' + s[:-2].strip()
    elif s.upper().endswith('DR'):
        s = s[:-2].strip()
    if s.endswith('-') and not s.startswith('-'):
        s = '-' + s[:-1]
    s = re.sub(r'[$,\s]', '', s)
    return float(s)
```

Verify both sides use the same units (actual dollars vs thousands vs millions).

### Comparison

For each line item:
1. Extract label, value, and cell reference from both sides
2. Compute difference: `Side A - Side B`
3. Check tolerance: `abs(difference) <= tolerance`
4. Record every comparison in evidence

After line-by-line comparison:
- Verify `sum(line items) == reported total` for each side
- If totals tie but lines don't, the net variance is zero — still report per-line variances
- List any items present on one side but not the other as "unmatched items"

### Discrepancy Classification

For each variance exceeding tolerance, classify the likely cause:
- **Timing difference** — different period cutoffs
- **Rounding** — accumulated rounding across many items
- **Classification difference** — same amount categorized differently
- **Computational error** — genuine discrepancy requiring review

---

## Document Handling

- **Understanding content** (summarizing, answering questions): Use MCP OCR / document-reading tools
- **Manipulating or producing a file**: First `download_file`, then use `file_excel_read` / `file_excel_write` directly. This preserves full structure and formatting.

---

## Guardrails

- **Discover before extracting**: Always call `excel_inspect` before reading specific ranges. Do not assume headers are in row 1 or data starts in row 2.
- **Formulas over hardcoding**: All derived values MUST be Excel formulas, not hard-coded numbers. Raw source data may be hard-coded.
- **Read-back validation**: Always read back and verify key cells after writing — do not assume writes succeeded.
- **Tolerance comparison**: When comparing floating-point amounts, use tolerance (`abs(a - b) < threshold`), not exact equality.
- **Read-only sources**: Never modify source workbooks — create new files for generated content.
- **Evidence recording**: Record every extracted value in the scratch pad immediately after reading. Do not accumulate across many tool calls.
- **Cap row reads**: For large workbooks, narrow the range in `excel_read_range` rather than reading entire sheets.
- **`data_only` flag**: Use true (default) for evaluated values; false only when inspecting formula strings.
- **Merged cell awareness**: Value lives in the top-left cell; adjacent cells are `None`. Check `merged_ranges` from `excel_inspect`.
- **Full column range**: Always check `dimensions.max_col` from `excel_inspect`, not just the print area.
