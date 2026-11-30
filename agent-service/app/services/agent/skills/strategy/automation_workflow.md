# Automation Workflow

> **TLDR:** How to approach file manipulation, calculations, document generation, and other automation tasks: assess scope first, process iteratively, validate incrementally.

## When to Activate

- Task type is `automation`
- Task involves file manipulation (Excel, document generation, calculations)
- Task requires processing multiple items or producing structured output

## Phase 1 — Scope Assessment

Before processing, understand what you're working with:

1. **Enumerate all items.** Count entities, documents, rows, or sections that need processing.
2. **Estimate per-item cost.** How many tool rounds does each item require? (download + parse + process + validate ≈ 3-5 rounds per item)
3. **Check budget feasibility.** Total estimated rounds vs. available budget. If infeasible, prioritize by importance and flag items that will be skipped.
4. **Identify shared setup.** Templates, reference data, or configuration that applies to all items — do this once, not per item.

Record the scope assessment in the scratch pad `current_hypothesis` section before starting.

## Phase 2 — Iterative Completion

Process items in priority order, validating as you go:

1. **Process in batches.** Complete one item fully (process + validate) before starting the next. This catches errors early.
2. **Validate incrementally.** After each item, check: does the output match expectations? Are intermediate values correct? Record each completed item in `extracted_values`.
3. **Accumulate, don't restart.** Each item builds on the previous. If item 3 fails, fix item 3 — don't redo items 1 and 2.
4. **Track completion.** Use `open_questions` to track remaining items. Update as each completes.

## Phase 3 — Validation-Fix Loop

After processing all items:

1. **Full validation pass.** Check the complete output for internal consistency: totals match, cross-references resolve, formatting is correct.
2. **Fix identified issues.** Correct errors found during validation. Record each correction in the scratch pad.
3. **Re-validate fixes only.** Don't re-check the entire output — just verify the corrected sections.
4. **Budget cap.** Spend at most 3 tool rounds on validation-fix cycles. If issues remain after 3 rounds, flag them with `[DRAFT — REQUIRES REVIEW]` and move on.

## Early Termination

Return partial results when:
- Budget is exhausted with items remaining — return completed items with a note listing skipped items
- A blocking dependency is missing (e.g., required template not found) — return what's possible and flag the blocker
- Per-item errors exceed 50% — the approach may be wrong; flag for replan rather than continuing

Never silently drop items. Every item in the scope assessment must appear in the output — either completed or explicitly flagged as incomplete.
