# Research Methodology

> **TLDR:** How to approach information-gathering tasks: explore scope before diving deep, build understanding incrementally, and know when to parallelize.

## When to Activate

- Task type is `research` or `combined`
- Task requires finding, analyzing, or synthesizing information from multiple sources
- The scope of what needs to be found is unclear at task start

## Phase 1 — Scope Exploration (first 20% of budget)

Before deep research, spend the first phase understanding what you're looking for and what's available.

1. **Parse the question.** Identify: what entity, what jurisdiction, what time period, what specific data points.
2. **Enumerate available resources.** Query the document store broadly to see what documents exist for this entity/period. Record the manifest in `extracted_values`.
3. **Assess scope.** Is this a single-document lookup or a multi-source synthesis? How many sub-questions does the task actually contain?
4. **Refine the plan.** If scope is larger than expected, request a replan. If scope is smaller, proceed directly to targeted extraction.

**Scoping deliverable:** An updated scratch pad with `open_questions` listing every data point still needed and `extracted_values` listing every resource identified. This is NOT the final output — it's the research map.

## Phase 2 — Targeted Extraction

With scope established, gather data points systematically:

1. **Prioritize by output impact.** Which data points are required for the output vs. nice-to-have?
2. **Direct access first.** For any document you've already identified by ID, download and parse it directly. Do not use RAG for known documents.
3. **One question at a time.** Each RAG query should target a specific data point. Build on prior results — don't repeat searches.
4. **Record immediately.** After each tool call that yields data, append to `extracted_values` before moving to the next query. Data loss from context truncation is the primary research risk.

## Phase 3 — Cross-Validation

Before synthesis, verify findings:

1. **Check internal consistency.** Do the numbers you found add up? Do entity names match across documents?
2. **Fill critical gaps.** If a required data point is missing, try 2-3 alternative approaches before recording a gap.
3. **Update hypothesis.** Write your current understanding in `current_hypothesis` — this frames the synthesis.

## When to Use Sub-Agents

**Parallelize when:**
- Two or more research streams are genuinely independent (e.g., researching federal law AND retrieving state return)
- Each stream requires different domain skills (e.g., one needs `excel/excel`, another needs `research/retrieval`)
- Combined budget is sufficient for both (each sub-agent gets ~30% of remaining budget)

**Do NOT parallelize when:**
- Results from one stream inform the queries for another (sequential dependency)
- The task has a single research thread that deepens progressively
- Remaining budget is below 15 tool rounds (insufficient to split)
