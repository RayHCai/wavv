# Output Validation

> **TLDR:** Domain-specific self-check patterns the agent applies to its own output before final submission. Catches ungrounded assertions, miscited references, arithmetic errors, and incomplete evidence trails.

## When to Activate

- Just before producing the final output JSON
- When assembling the response from accumulated evidence
- When the plan includes an explicit validation or QA phase
- Before calling `mcp_submit_agent_task_response`

## Approach

Run these checks as the LAST phase before output submission. Each check can pass, fail-and-fix, or fail-and-flag. The goal is to fix what can be fixed and surface what cannot.

### Check 1 — Dollar Amount Traceability

Every dollar amount in the output must trace to a specific source.

1. Scan the output JSON for all numeric values that represent dollar amounts
2. For each amount, verify it has a corresponding evidence ledger entry via `update_evidence`
3. The evidence entry must include a concrete source reference:
   - Excel cell: `document_id:SheetName!CellRef`
   - Document field: `document_id:page_N` or `document_id:field_name`
   - Computed: source formula with component references
4. **If an amount lacks a source**:
   - Search the evidence ledger for the value (it may exist under a different field path)
   - If found, add the cross-reference
   - If not found, mark the amount as `[UNVERIFIED — no source reference]` in any text fields
   - Set the field's confidence to `low` in the evidence ledger

### Check 2 — Citation Verification

Every IRC section, Treasury Regulation, or statute cited in the output must have been returned by a search/research tool in THIS session.

1. Scan the output for statutory reference patterns:
   - IRC/Code: `IRC §`, `Section`, `Code §`, `I.R.C. §`
   - Regulations: `Treas. Reg.`, `Reg. §`, `Treasury Regulation`
   - Revenue procedures: `Rev. Proc.`, `Revenue Procedure`
   - State statutes: state-specific patterns (e.g., `CGS §`, `Tax Law §`)
2. For each citation, verify it appears in an evidence ledger entry whose source indicates an MCP research tool (e.g., `external_search:IRC_199A`, `mcp_chat:...`)
3. **If a citation was NOT retrieved by a tool this session**:
   - Remove the citation from the output text
   - Replace with a generic reference: `[statutory authority to be confirmed]`
   - Add a note to `attorney_review_notes`: `"Citation IRC §XXX was not verified via research tool — removed"`
   - Set `requires_human_review: true`

### Check 3 — Table Cross-Footing

For any table in the output with numeric columns:

1. Identify all tables in the output (arrays of objects with numeric values)
2. For each table with a totals row:
   - Verify each column total equals the sum of individual row values
   - Use tolerance-based comparison: `abs(computed_sum - stated_total) <= tolerance`
   - Tolerance: $0.01 for accounting, $1.00 for tax compliance
3. For tables with both row and column totals:
   - Verify the grand total via both paths (sum of row totals == sum of column totals)
4. **If a cross-foot error is found**:
   - Recompute the correct total
   - Fix the value in the output
   - Record the correction in the scratch pad: `"Cross-foot correction: [field] was [wrong], corrected to [right]"`

### Check 4 — Evidence Ledger Completeness

Verify every required output field is backed by evidence or has an explicit gap.

1. List all required output fields from the evaluation schema (from the metrics rubric)
2. For each required field:
   - Check if the evidence ledger has at least one entry for that field path
   - If populated: verify the output value matches the ledger's best value (highest confidence)
   - If missing: check if a gap was recorded via `add_gap` with queries tried
3. **If a required field is empty with no gap recorded**:
   - Record the gap: `update_evidence` → `add_gap` with `queries_tried: ["(discovered during validation)"]`
   - Populate the field with a placeholder if appropriate, or set to `null`
   - Add to `missing_documents` or equivalent metadata field

### Check 5 — Internal Consistency

Verify the output's metadata fields align with its content.

1. **`confidence_score` alignment**:
   - Count evidence entries by confidence level (high, medium, low)
   - Count unresolved gaps
   - Expected score:
     - All high-confidence, no gaps: `>= 0.8`
     - Some medium-confidence or minor gaps: `0.5–0.8`
     - Significant gaps or low-confidence entries: `< 0.5`
   - If the stated score doesn't align, adjust it with a note in scratch pad

2. **`requires_human_review` alignment**:
   - Must be `true` if ANY of:
     - Output contains `[DRAFT — REQUIRES REVIEW]` markers
     - Any citation was removed (Check 2)
     - Any required field has no evidence (Check 4)
     - Confidence score < 0.5
     - `attorney_review_notes` is non-empty
   - If `requires_human_review` is `false` but conditions warrant `true`, change it

3. **`missing_documents` alignment**:
   - If evidence gaps reference documents that could not be located, they must appear in `missing_documents`
   - If `missing_documents` is empty but gaps mention missing docs, populate it

## Validation Budget

Self-validation should take **at most 2-3 tool rounds**. This is a check phase, not a re-execution:

- Round 1: Read evidence ledger summary, scan output for amounts and citations
- Round 2: Perform cross-footing calculations, check consistency
- Round 3 (if needed): Fix issues found and record corrections

Do not use validation as an excuse to run additional research or extraction. If validation reveals that critical evidence is missing, record it as a gap and flag for human review — do not restart the research phase.

## Tools Required

- `update_evidence` — read accumulated evidence and record new gaps discovered during validation
- `scratch_pad` — record validation results, corrections made, and any issues found

## Guardrails

- Self-validation is NOT optional — it is the last phase before submission
- If a check fails and cannot be fixed, record the failure in `attorney_review_notes` or equivalent output field
- Never suppress a check failure — always surface it in the output metadata
- Cross-footing must use tolerance-based comparison ($0.01 for accounting, $1.00 for tax)
- Never fabricate evidence to pass a check — it is better to flag a gap than to invent a source
- The agent should spend at most 2-3 tool rounds on validation — budget your checks efficiently
- Validation corrections must be logged in the scratch pad for audit trail
