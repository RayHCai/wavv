# Table Understanding

> **TLDR:** Navigate complex Excel workbook layouts — multi-sheet structures, merged cells, variable header rows, column-per-state vs row-per-state orientations. Use when a workbook's structure is unknown or non-standard.

## When to Activate

- The workbook has multiple sheets and you need to identify the relevant one
- Headers are not in row 1 (common in compliance workpapers)
- The layout uses column-per-state, row-per-state, or mixed orientations
- Merged cells, hidden rows/columns, or non-standard formatting is present
- You receive a `fuzzy_match_header` result with low similarity scores

## Approach

### Step 1 — Survey the Workbook

Always start by listing all sheets to understand scope:

```python
from excel_toolkit import sheet_names
sheets = sheet_names(path)
# Returns: ["Summary", "State Detail", "Federal", "Adjustments"]
```

### Step 2 — Identify Layout Orientation

Read the first 15 rows of a sheet to detect the layout pattern:

```python
from excel_toolkit import cell_range
preview = cell_range(path, sheet, "A1:Z15")
```

Look for these common patterns:

| Pattern | Signal | Example |
|---------|--------|---------|
| Column-per-state | State abbreviations in header row | `A1="Line Item", B1="[ST1]", C1="[ST2]", D1="[ST3]"` |
| Row-per-state | State names in column A, metrics in header | `A2="[State]", B1="Gross Income", C1="Deductions"` |
| Nested headers | Multi-row headers with merged cells | `A1="Income", A2="Federal", B2="State"` |
| Summary + detail | One summary sheet referencing detail sheets | `=Detail!D15` formulas in summary cells |

### Step 3 — Locate the Header Row

When headers aren't in row 1, use `fuzzy_match_header` without specifying `header_row` — it auto-scans rows 1–15:

```python
from excel_toolkit import fuzzy_match_header
matches = fuzzy_match_header(path, sheet, "<target_jurisdiction>")
# The 'header_row' field in results tells you which row was used
```

If auto-scan fails, examine the preview from Step 2 to visually identify the header row, then pass it explicitly:

```python
matches = fuzzy_match_header(path, sheet, "<target_jurisdiction>", header_row=8)
```

### Step 4 — Handle Non-Standard Layouts

**Row-per-state layout:** When states are in rows instead of columns, adapt the extraction:

```python
# Find the state row
from excel_toolkit import cell_range
data = cell_range(path, sheet, "A1:A100")
state_row = next(i+1 for i, row in enumerate(data) if row[0] and target_state in str(row[0]))

# Read that row's values
row_data = cell_range(path, sheet, f"A{state_row}:Z{state_row}")
```

**Multi-sheet references:** When a summary cell contains a formula referencing another sheet, use `trace_formula` to follow the chain:

```python
from excel_toolkit import trace_formula
result = trace_formula(path, "Summary", "D15")
# If formula is "=Detail!D15", precedents will reference the Detail sheet
```

### Step 5 — Validate Structure

Before extracting data, confirm:
1. The column/row you identified actually contains numeric values
2. The label column aligns with the data column (no off-by-one from merged cells)
3. The data range doesn't extend into totals or subtotals you need to exclude

## Tools Required

- `python3` — run excel_toolkit functions
- `file_excel` — direct cell reads for spot-checks
- `extract_excel_data` — automated pipeline (handles common layouts)

## Guardrails

- Never assume headers are in row 1 — always verify
- When `fuzzy_match_header` returns multiple matches, prefer the one with highest similarity and confirm by reading a few data cells
- If a workbook uses merged cells, the value lives in the top-left cell of the merge range — adjacent cells read as `None`
- Record the discovered layout (orientation, header row, column mapping) in evidence so subsequent steps don't re-discover it

## Edge Cases

### Hidden Rows and Columns

Compliance workpapers often hide detail rows or columns to simplify the printed view. Hidden rows/columns still contain data and formulas that may be critical to the analysis.

**Detection:**

```python
from openpyxl import load_workbook
wb = load_workbook(path)
ws = wb[sheet]

# Find hidden rows
hidden_rows = [row for row in range(1, ws.max_row + 1) if ws.row_dimensions[row].hidden]

# Find hidden columns
from openpyxl.utils import get_column_letter
hidden_cols = [
    get_column_letter(col)
    for col in range(1, ws.max_column + 1)
    if ws.column_dimensions[get_column_letter(col)].hidden
]
```

**Handling:**
- Always check for hidden rows/columns before extraction — extracted data may be incomplete without them
- `cell_range()` reads ALL cells including hidden ones (correct behavior)
- When reporting results, note which data came from hidden rows/columns — the reviewer may need this context
- If hidden rows contain subtotals or detail breakdowns, include them in the analysis

### Named Ranges

Tax workpapers frequently use named ranges for key values (e.g., `FederalTaxableIncome`, `ApportionmentFactor`, `TotalCredits`).

**Discovery:**

```python
wb = load_workbook(path)
for name in wb.defined_names.definedNameList:
    for sheet_title, cell_range in name.destinations:
        print(f"{name.name} → {sheet_title}!{cell_range}")
```

**Handling:**
- When `trace_formula()` encounters a named range, it resolves the reference automatically
- If you need to find a specific value (e.g., federal taxable income), searching named ranges FIRST can save multiple `fuzzy_match_header` calls
- Named ranges are workbook-scoped by default but can be sheet-scoped — check both levels
- Record discovered named ranges in the scratch pad for reference in subsequent steps

### Data Validation Dropdowns

State apportionment workpapers commonly use dropdowns for jurisdiction selection, filing method, and apportionment formula type (e.g., three-factor, single sales factor).

**Detection:**

```python
ws = wb[sheet]
for dv in ws.data_validations.dataValidation:
    print(f"Cells: {dv.sqref}, Type: {dv.type}, Values: {dv.formula1}")
```

**Handling:**
- Dropdown selections affect which formulas activate — always read the selected value BEFORE interpreting dependent cells
- Common dropdowns in tax workpapers:
  - State abbreviation selectors (determines which column/row to populate)
  - "Yes/No" compliance flags (determines if a section applies)
  - Filing method (separate/combined/consolidated)
  - Apportionment formula type (three-factor/single sales factor)
- If a dropdown value is empty or unexpected, record it as a potential issue in evidence

### Print Area Artifacts

Workpapers set print areas that may not cover all data columns. Data outside the print area is still valid and may contain critical supporting detail.

- If extraction seems to miss columns, check the print area: `ws.print_area`
- Always use the full column range (A to the actual max column via `ws.max_column`), not just the print area range
- Print areas sometimes exclude notes/comments columns that contain important context
