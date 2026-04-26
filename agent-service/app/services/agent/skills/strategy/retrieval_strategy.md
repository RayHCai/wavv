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

Each retry MUST vary at least one search axis (entity name form, document type, jurisdiction, time range, specificity level) — synonym swaps do not count.

**Max 5 total attempts per data point.** Choose the most promising axis to vary at each step based on what prior results revealed — there is no required order. Start targeted and broaden progressively when narrow queries fail.

Available broadening axes:
- Jurisdiction (neighboring states, federal-level, "all states")
- Time range (adjacent years, remove year constraint)
- Entity scope (parent company, combined group, affiliated entities)
- Document type (any document mentioning the data point)
- Specificity level (drop a constraint, widen the question)

**Stop early when:**
- You found the information you need
- The system explicitly states no matching documents exist
- Two consecutive responses return the same irrelevant results
- Further query variations are unlikely to surface new results

After exhausting attempts, record the gap in `open_questions` and move on.

## Negative Search Protocol

A single negative result is NEVER conclusive. Before marking data as unavailable:

1. Try structurally diverse queries — vary entity form, document type, jurisdiction, period, or strategy.
2. Log each failed query in `open_questions` with the exact query text and axes varied.
3. Never assert a value was "not filed" or "does not exist" based on search failure alone. State: "The document was not located using [N] query variations."

## Domain-Specific Retrieval

For specialized document types, load the relevant domain skill:
- **Tax documents** → `tax/document_retrieval` (naming conventions, fallback ladder)
- **Statutory/regulatory** → `research/retrieval` (external search, citation verification)
