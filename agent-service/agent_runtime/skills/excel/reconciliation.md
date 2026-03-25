# Cross-Document Reconciliation

> **TLDR:** Compare numeric data across two or more Excel documents to verify they tie — matching schedules to returns, workpapers to summaries, or notice amounts to filed figures. Use when the task asks "do these numbers match?" or "does this schedule tie to the return?"

## When to Activate

- Task requires reconciling two schedules or documents
- Task asks whether a notice amount matches the filed return
- Task involves cross-workbook comparison of figures
- Plan references "reconciliation", "tie-out", "cross-check", or "verify against"
- Task requires building a reconciliation schedule showing variances

## Approach

### Step 1 — Identify the Two Sides

Define the comparison clearly before extracting any data:

1. **Side A**: The "should be" values (e.g., workpaper computation, prior year return, expected amount)
2. **Side B**: The "actual" values (e.g., filed return, notice assessment, GL balance)
3. For each side, identify the source document, sheet, and cell range
4. Record the comparison definition in the scratch pad

### Step 2 — Normalize for Comparison

Before comparing values, normalize both sides to a common representation:

**Sign conventions** — tax documents use varied notation:

| Format | Example | Normalized |
|--------|---------|------------|
| Parenthetical negative | `(1,234.56)` | `-1234.56` |
| CR/DR suffix | `1,234.56 CR` | `-1234.56` (credit = negative income) |
| Trailing minus | `1,234.56-` | `-1234.56` |
| Red font negative | `1,234.56` (red) | `-1234.56` (check cell format) |
| Dash for zero | `—` or `-` | `0.00` |

Normalization in Python:
```python
import re

def normalize_amount(val: str | float | int | None) -> float:
    if val is None or val == '' or val == '—' or val == '-':
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip()
    # Parenthetical negatives
    if s.startswith('(') and s.endswith(')'):
        s = '-' + s[1:-1]
    # CR/DR
    if s.upper().endswith('CR'):
        s = '-' + s[:-2].strip()
    elif s.upper().endswith('DR'):
        s = s[:-2].strip()
    # Trailing minus
    if s.endswith('-') and not s.startswith('-'):
        s = '-' + s[:-1]
    # Remove commas, dollar signs, spaces
    s = re.sub(r'[$,\s]', '', s)
    return float(s)
```

**Rounding and tolerance**:

| Context | Tolerance | Rationale |
|---------|-----------|-----------|
| Tax compliance | $1.00 | IRS and most states accept rounding |
| Financial statement | $0.01 | Penny-precise accounting |
| Informal reconciliation | $10.00 | Materiality-based |
| Apportionment factors | 0.0001 (4 decimals) | Percentage precision |

Select the tolerance based on the task context. When uncertain, use $1.00 for tax tasks.

**Scale**: Verify both sides use the same units (actual dollars vs thousands vs millions).

### Step 3 — Perform Line-by-Line Comparison

For each line item present on either side:

1. Extract the label, value, and cell reference from Side A
2. Extract the corresponding value and cell reference from Side B
3. Compute the difference: `Side A - Side B`
4. Determine if the difference is within tolerance: `abs(difference) <= tolerance`
5. Record via `update_evidence` → `add_entry`:
   - `field_path`: `reconciliation.{line_item_label}`
   - `value`: `{side_a, side_b, difference, within_tolerance}`
   - `source`: Both cell references

### Step 4 — Reconcile Totals

After line-by-line comparison:

1. Compare the aggregate totals from each side
2. Verify: `sum(Side A line items) == Side A total` and same for Side B
3. If line items tie but totals don't, check for:
   - Items present on one side but not the other ("unmatched items")
   - Subtotal lines being double-counted
   - Hidden rows containing additional items
4. If totals tie but individual lines don't, the net variance is zero — still report per-line variances

### Step 5 — Document Discrepancies

For each variance exceeding tolerance:

1. Record the exact amount and both source cell references
2. Classify the likely cause:
   - **Timing difference**: Different period cutoffs
   - **Rounding**: Accumulated rounding across many line items
   - **Classification difference**: Same amount categorized differently
   - **Amended vs original**: One side reflects an amendment
   - **Computational error**: Genuine discrepancy requiring review
3. Record as evidence: `update_evidence` → `add_entry` with source and confidence level
4. If the cause cannot be determined, record as a gap: `update_evidence` → `add_gap`

## Output Structure

When producing a reconciliation as output, include:

```
reconciliation:
  side_a_source: {document, sheet, description}
  side_b_source: {document, sheet, description}
  tolerance: amount
  line_items: [{label, side_a, side_b, difference, within_tolerance, notes}]
  unmatched_items: [{side, label, value, source}]
  total_variance: amount
  reconciled: bool  # true only if ALL items within tolerance
```

## Tools Required

- `python3` — excel_toolkit functions for extraction + normalization + comparison logic
- `file_excel` — spot-check individual cells for verification
- `download_file` — retrieve documents for comparison

## Guardrails

- Never declare "reconciled" if ANY line item exceeds the stated tolerance
- Always show both sides of every comparison — do not just state the difference
- Record every variance via `update_evidence` even if it is within tolerance
- If one side has items the other lacks, list them explicitly as "unmatched items"
- Use the same column/row identification method for both sides (consistency)
- State the tolerance used and its basis (tax compliance, financial statement, etc.)
- If source documents could not be obtained, record as gap — do not skip the reconciliation
