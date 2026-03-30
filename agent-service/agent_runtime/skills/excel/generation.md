# Workpaper Generation

> **TLDR:** Construct new Excel workbooks from scratch — compliance workpapers, reconciliation schedules, summary templates. Use when the task requires CREATING a new spreadsheet rather than reading an existing one.

## When to Activate

- Task requires producing a new Excel workbook (compliance workpaper, schedule, template)
- Task involves assembling data from multiple sources into a formatted spreadsheet
- Task references building reconciliation schedules, apportionment workpapers, or tax computation sheets
- Plan steps reference `file_excel_write` or creating new worksheets

## Approach

### Step 1 — Define the Workbook Structure

Before writing any cells, plan the full layout:

1. List the sheets needed and their purpose (e.g., Summary, per-jurisdiction detail sheets)
2. Choose an orientation per sheet:
   - **Column-per-state**: States as column headers, line items as rows (best for multi-jurisdiction comparison)
   - **Row-per-state**: States as rows, data fields as columns (best for single-metric comparison)
3. Identify which sheets feed other sheets (detail → summary relationships)
4. Record the planned structure in the scratch pad

### Step 2 — Set Up Headers and Labels

Use `file_excel_write` to create the skeleton:

1. Write header rows with descriptive labels (bold formatting)
2. Establish the label column (typically column A) with row identifiers
3. Apply column widths appropriate to the content type:
   - Labels: 30-40 characters
   - Dollar amounts: 15-20 characters
   - Percentages: 10-12 characters
4. Freeze the header row and label column for navigation

### Step 3 — Populate Data Cells

Insert values sourced from the evidence ledger:

1. For each data point, look up the corresponding evidence entry
2. Write the value to the appropriate cell
3. For raw source data (not derived), hard-coded values are acceptable
4. For any value that will be referenced by other cells, use consistent cell positioning

### Step 4 — Insert Formulas

All derived values MUST be Excel formulas, not hard-coded numbers:

1. Use `=SUM()` for totals, `=SUMIF()` for conditional aggregation
2. For complex formula construction, reference `formula_authoring.md` (call `lookup_skill` if not loaded)
3. Pattern for tax computations:
   - Income lines: raw values or `=SUM(component_range)`
   - Adjustment lines: `=federal_amount + additions - subtractions`
   - Tax computation: `=taxable_income * rate`
   - Credits: `=SUM(credit_range)`
   - Net tax: `=tax_computed - total_credits`
4. Validate every formula result against the expected value from evidence

### Step 5 — Multi-Sheet Assembly

For workbooks with detail and summary sheets:

1. Build detail sheets first (they are the data source)
2. Summary sheet cells reference detail sheets: `='[State1] Detail'!B10`, `='[State2] Detail'!B10`
3. Use consistent cell positioning across detail sheets so summary formulas are uniform
4. Cross-sheet `SUM` for aggregation: `=SUM('[State1] Detail'!B10, '[State2] Detail'!B10, ...)`

### Step 6 — Apply Formatting

1. **Number formatting**: Dollar amounts with `$#,##0.00`, percentages with `0.00%`, dates with `MM/DD/YYYY`
2. **Negative values**: Use parenthetical format `($#,##0.00)` for tax workpapers (standard convention)
3. **Conditional formatting**: Highlight negative values, flag variances exceeding tolerance
4. **Print area**: Set to cover all meaningful columns; exclude scratch/notes columns
5. **Frozen panes**: Freeze row 1 (headers) and column A (labels)

### Step 7 — Validate the Output

1. Read back key cells using `cell_range()` with `data_only=True` to verify formula results
2. Cross-foot: verify that row totals equal column totals where applicable
3. Compare generated values against evidence ledger entries
4. Record the generated file path via `update_evidence` → `add_document_ref`

## Template Patterns

### Reconciliation Schedule

| Column | Content |
|--------|---------|
| A | Description / Line Item |
| B | Per Return (filed amount) |
| C | Per Notice (assessed amount) |
| D | Difference (`=B-C`) |
| E | Notes / Explanation |

### Compliance Workpaper

Multi-sheet structure:
- **Summary**: One row per state, columns for key figures (taxable income, tax, credits, net due)
- **Detail sheets** (one per jurisdiction): Full computation with line items as rows

### Tax Computation Schedule

Row structure (top to bottom):
1. Gross income items
2. Deductions and adjustments
3. Taxable income (= income - deductions)
4. Tax rate applied
5. Gross tax (= taxable income * rate)
6. Credits
7. Net tax due (= gross tax - credits)

## Tools Required

- `file_excel_write` — create and write to Excel workbooks
- `python3` — programmatic workbook construction via openpyxl (for complex formatting, batch operations)
- `file_excel_read` — verify generated output by reading back cells

## Guardrails

- All derived values MUST be formulas, not hard-coded numbers (Excel Formula Quality Rule)
- Always read back and verify key cells after writing — do not assume the write succeeded
- Use consistent number formatting across all sheets in a workbook
- Record the generated file path in the evidence ledger via `update_evidence` → `add_document_ref`
- Never overwrite source workbooks — always create new files with distinct names
- If the generated workbook will be a client deliverable, set `requires_human_review: true`
