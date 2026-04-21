# Retrieval Strategy

> **TLDR:** Consolidated methodology for finding and accessing documents — when to use direct access vs. RAG, how to formulate queries, and when to stop retrying.

## When to Activate

- Task type is `retrieval` or `combined`
- Task requires locating specific documents, data points, or authoritative references
- Plan steps involve MCP document or search tools

## Decision: Direct Access vs. RAG Discovery

| Situation | Method | Why |
|-----------|--------|-----|
| Document IDs provided in input context | **Direct access** — download and parse | Faster, cheaper, full file content |
| Need to find documents you don't have IDs for | **RAG discovery** — search the document store | Only option for unknown documents |
| RAG already identified a document by name/ID | **Pivot to direct access** | RAG returns truncated chunks, not full files |

**NEVER use RAG to look up a document whose ID you already have.** This is the #1 retrieval budget waste pattern.

## Query Formulation

The RAG index uses semantic embeddings. Write queries as natural-language questions, not keyword dumps.

**Effective queries:**
- `What [deduction type] did [Entity] claim on its [year] [state form]?`
- `What was the total apportionment factor for [Entity] in [State] [year]?`

**Ineffective queries (worse retrieval):**
- `[Entity] [State] [form] [year] [deduction type] [schedule] workpaper` — keyword dump, no semantic signal
- `tax deduction rules` — too vague

Every document search has four coordinates — use them to scope your query:
1. **Entity name** — who filed it (try at least 2 name forms)
2. **Jurisdiction + form type** — what they filed
3. **Tax year / period** — when
4. **Specific schedule or line item** — where on the document

## Retry Strategy

Each retry MUST use a **substantially different query** — not just synonym swaps.

### Phase 1 — Reword (max 3 attempts)

| Attempt | Strategy |
|---------|----------|
| 1st | Primary query — natural-language question using all four coordinates |
| 2nd | Reformulate — different question angle, swap entity name form, change document type term |
| 3rd | Broaden — drop one constraint (e.g., remove jurisdiction, widen date range) |

### Phase 2 — Broaden (max 2 attempts, only if Phase 1 failed)

Preserve core intent but expand exactly one search dimension per attempt:
- Expand jurisdiction (neighboring states, federal-level, "all states")
- Expand time range (adjacent years, remove year constraint)
- Expand entity scope (parent company, combined group, affiliated entities)
- Expand document type (any document mentioning the data point)

### Hard Stop

After 5 total attempts (3 rewords + 2 broadenings), record the gap in `open_questions` and move on. Do not invent further query variations.

### Early Termination

Stop immediately if:
- The system explicitly states no matching documents exist
- Two consecutive responses return the same irrelevant results
- The response covers a different entity/jurisdiction/year with no path to the target data

## Negative Search Protocol

A single negative RAG result is NEVER conclusive. Before marking data as unavailable:

1. Attempt at least **3 structurally diverse queries** — vary entity form, document type, jurisdiction, period, or strategy.
2. Log each failed query in `open_questions` with the exact query text and axes varied.
3. Never assert a value was "not filed" or "does not exist" based on search failure alone. State: "The document was not located using [N] query variations."

## Domain-Specific Retrieval

For specialized document types, load the relevant domain skill:
- **Tax documents** → `tax/document_retrieval` (naming conventions, fallback ladder)
- **Statutory/regulatory** → `research/retrieval` (external search, citation verification)
