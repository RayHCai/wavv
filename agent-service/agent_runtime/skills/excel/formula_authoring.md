# Formula Authoring

> **TLDR:** Construct correct, robust Excel formulas — nested SUMIFs, VLOOKUPs, dynamic ranges, and conditional calculations. Use when the task requires writing formulas into a workbook, especially for tax workpapers where a wrong formula equals a material error.

## When to Activate

- Task requires inserting formulas into an Excel workbook
- Task involves building computation schedules with derived values
- Generated workpaper needs SUMIF, VLOOKUP, INDEX/MATCH, or nested IF formulas
- Plan references formula construction, computation logic, or derived cell values

## Formula Patterns

### Summation

| Pattern | Use When | Example |
|---------|----------|---------|
| `=SUM(B2:B50)` | Simple column total | Total income |
| `=SUMIF(A2:A50,"<criteria>",B2:B50)` | Single-criteria sum | Sum amounts matching a category |
| `=SUMIFS(C2:C50,A2:A50,"<criteria>",B2:B50,">0")` | Multi-criteria sum | Sum positive amounts matching criteria |
| `=SUBTOTAL(109,B2:B50)` | Sum ignoring hidden rows | Filtered workpaper total |

Always verify criteria range and sum range have the same number of rows.

### Lookup

| Pattern | Use When | Example |
|---------|----------|---------|
| `=VLOOKUP(A2,Sheet2!A:C,3,FALSE)` | Simple vertical lookup | Find tax rate for entity |
| `=INDEX(C2:C50,MATCH(A2,A2:A50,0))` | Flexible lookup (preferred) | Find value by label |
| `=XLOOKUP(A2,Sheet2!A:A,Sheet2!C:C,"Not Found")` | Modern lookup with default | Lookup with fallback |

**VLOOKUP pitfalls**:
- Always use `FALSE` (exact match) unless approximate match is intentionally needed
- VLOOKUP can only look right — use INDEX/MATCH for leftward lookups
- The `col_index_num` is fragile if columns are inserted/deleted — prefer INDEX/MATCH

### Conditional

| Pattern | Use When | Example |
|---------|----------|---------|
| `=IF(B2>0,B2*0.21,0)` | Simple branch | Apply tax rate if positive |
| `=IF(B2>1000000,B2*0.21,IF(B2>50000,B2*0.15,B2*0.1))` | Tiered rates | Graduated tax brackets |
| `=IFS(A2="Corp",0.21,A2="LLC",0.37,TRUE,0)` | Multiple conditions (cleaner) | Entity type rate lookup |
| `=IFERROR(B2/C2,0)` | Error-safe division | Apportionment factor |

For nested IFs deeper than 3 levels, use a lookup table + INDEX/MATCH instead — nested IFs are error-prone and unreadable.

### Dynamic Ranges

| Pattern | Use When | Example |
|---------|----------|---------|
| `=SUM(OFFSET(B1,1,0,COUNTA(A:A)-1,1))` | Variable-length data | Sum all data rows |
| `Table1[Amount]` | Structured reference (Excel Table) | Sum table column |
| Named range `FederalTaxableIncome` | Key values referenced often | Reusable cell reference |

Prefer structured table references when data is in an Excel Table. Use named ranges for key computed values that other sheets will reference.

### Tax-Specific Formulas

**Three-factor apportionment**:
```
=( PropertyFactor + PayrollFactor + SalesFactor ) / 3
```
Where each factor is: `=State_Amount / Total_Amount`

**State modification**:
```
=FederalTaxableIncome + TotalAdditions - TotalSubtractions
```

**Tax computation**:
```
=StateTaxableIncome * TaxRate
=GrossTax - TotalCredits
```

**Estimated payment**:
```
=AnnualTaxLiability / 4   (quarterly)
=AnnualTaxLiability * 0.25 (equivalent)
```

## Validation Patterns

Every formula must be validated after writing. Follow this sequence:

### Step 1 — Write the Formula

Use `file_excel_write` to insert the formula string into the target cell:
```python
# Write a formula (note: formulas start with =)
file_excel_write(path, sheet, "C10", "=SUM(C2:C9)")
```

### Step 2 — Read Back the Evaluated Value

Use `cell_range` with `data_only=True` to read the computed result:
```python
result = cell_range(path, sheet, "C10", data_only=True)
evaluated_value = result[0][0]
```

### Step 3 — Cross-Check Against Known Value

Compare the formula result against the expected value from the evidence ledger:
```python
expected = 45678.00  # from evidence ledger
actual = evaluated_value
tolerance = 0.01
assert abs(actual - expected) <= tolerance, f"Formula mismatch: expected {expected}, got {actual}"
```

### Step 4 — Test Edge Cases

For formulas handling variable data, verify behavior with:
- **Zero values**: Does the formula handle `0` correctly (no division by zero)?
- **Negative values**: Does the sign convention hold?
- **Missing references**: If a referenced cell is empty, what happens?
- **Boundary values**: For tiered formulas, test values at each threshold

## Common Errors and Prevention

| Error | Cause | Prevention |
|-------|-------|------------|
| `#REF!` | Deleted or moved cell reference | Use named ranges; verify references before writing |
| `#VALUE!` | Type mismatch (text in numeric formula) | Use `VALUE()` to coerce text to number; check source data types |
| `#DIV/0!` | Denominator is zero | Wrap with `=IFERROR(formula, 0)` or `=IF(denom=0, 0, num/denom)` |
| Wrong sign | Deduction entered as positive | Verify sign convention before formula; use `=ABS()` when needed |
| Circular reference | Cell references itself directly or indirectly | Trace the full precedent chain before writing |
| Off-by-one range | `SUM(B2:B10)` when data goes to B11 | Verify range bounds against actual data extent |
| Stale cache | `data_only=True` reads last-saved values | Re-save the workbook after writing formulas before reading back |

## Tools Required

- `file_excel_write` — insert formulas into cells
- `python3` — programmatic formula construction for batch operations via openpyxl
- `file_excel_read` — verify formula results (`data_only=True` for values, `data_only=False` for formula strings)
- `trace_formula` — inspect existing formula precedent chains before modifying

## Guardrails

- NEVER hard-code a derived value — always use a formula
- Always verify formula results by reading back the evaluated value after writing
- For SUMIF/SUMIFS: verify the criteria range and sum range are the same length
- For VLOOKUP: always use `FALSE` (exact match) unless approximate match is explicitly needed
- Test every formula with at least one known value before finalizing the workbook
- Record each written formula in the evidence ledger with the cell reference and expected value
- For nested IFs beyond 3 levels, refactor to a lookup table + INDEX/MATCH
- Never modify formulas in source workbooks — create new workbooks for generated content
