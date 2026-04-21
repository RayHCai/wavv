# Output Validation

> **TLDR:** Domain-specific self-check patterns the agent applies to its own output before final submission. Catches ungrounded citations, incomplete evidence trails, and internal inconsistencies.

**Note:** Math consistency (cross-footing, subtotal verification) and source traceability (dollar amounts traced to scratch pad) are verified programmatically by the hard evaluator after submission. Focus your self-validation on the semantic checks below that require judgment.

## When to Activate

- Just before producing the final output JSON
- When assembling the response from accumulated evidence
- When the plan includes an explicit validation or QA phase

## Approach

Run these checks as the LAST phase before output submission. Each check can pass, fail-and-fix, or fail-and-flag. The goal is to fix what can be fixed and surface what cannot.

### Check 1 — Citation Verification

Every IRC section, Treasury Regulation, or statute cited in the output must have been returned by a search/research tool in THIS session.

1. Scan the output for statutory reference patterns:
   - IRC/Code: `IRC §`, `Section`, `Code §`, `I.R.C. §`
   - Regulations: `Treas. Reg.`, `Reg. §`, `Treasury Regulation`
   - Revenue procedures: `Rev. Proc.`, `Revenue Procedure`
   - State statutes: state-specific citation patterns
2. For each citation, verify it appears in the scratch pad `extracted_values` with a source indicating an MCP research tool
3. **If a citation was NOT retrieved by a tool this session**:
   - Remove the citation from the output text
   - Replace with a generic reference: `[statutory authority to be confirmed]`
   - Note the removal in the output text: `"Citation IRC §XXX was not verified via research tool — removed"`
   - Add a `[DRAFT — REQUIRES REVIEW]` marker to the affected section

### Check 2 — Evidence Completeness

Verify every required output element is backed by evidence or has an explicit gap.

1. List all required output elements from the evaluation criteria
2. For each required element:
   - Check if the scratch pad `extracted_values` has at least one entry for it
   - If populated: verify the output value matches the scratch pad's best value
   - If missing: check if a gap was recorded in `open_questions`
3. **If a required element is empty with no gap recorded**:
   - Record the gap in the scratch pad `open_questions` section
   - Mark the corresponding section of output text as `[DRAFT — REQUIRES REVIEW]`

### Check 3 — Internal Consistency

Verify the output text is internally consistent.

1. **Review marker completeness**: Every section with uncertain or missing data must have a `[DRAFT — REQUIRES REVIEW]` marker. Scan for unmarked gaps.

2. **Gap disclosure**: If the scratch pad `open_questions` lists unresolved items, each must be surfaced in the output text — either answered or explicitly noted as unresolved.

3. **Missing document disclosure**: If evidence gaps reference documents that could not be located, list them in the output text so the reviewer knows what was unavailable.

## Validation Budget

Self-validation should take **at most 1-2 tool rounds**. This is a check phase, not a re-execution:

- Round 1: Read scratch pad summary, scan output for citations and completeness
- Round 2 (if needed): Fix issues found and record corrections

Do not use validation as an excuse to run additional research or extraction. If validation reveals that critical evidence is missing, record it as a gap and flag for human review — do not restart the research phase.

## Guardrails

- Self-validation is NOT optional — it is the last phase before submission
- If a check fails and cannot be fixed, record the failure in the output text with a `[DRAFT — REQUIRES REVIEW]` marker
- Never suppress a check failure — always surface it in the output
- Never fabricate evidence to pass a check — it is better to flag a gap than to invent a source
- Validation corrections must be logged in the scratch pad for audit trail
