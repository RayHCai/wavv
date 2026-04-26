# Research / Chunk Retrieval
> **TLDR:** Use RAG search tools to retrieve document chunks from the internal document store or external regulatory indexes. Each search returns chunk arrays — not full documents. Treat every call as a retrieval operation that produces raw chunks requiring downstream extraction.

## What RAG Search Returns

The RAG search tool is a **chunk retrieval endpoint**. It queries a semantic index and returns an array of ranked chunks. Each chunk contains:

- **Text content** — a passage extracted from a source document (may be OCR'd, may be truncated mid-sentence)
- **Citation marker** — each chunk is assigned a `[N]` marker by the harness, shown in the content header
- **Relevance ranking** — chunks are ordered by semantic similarity to your query

The endpoint does NOT return:
- Complete documents (chunks are fragments, typically 200-800 tokens)
- Structured data (tables and numbers may be garbled by OCR or chunking boundaries)
- Verified values (chunk text is approximate — never treat extracted numbers as authoritative)

## When to Use

- You need to **discover** documents whose IDs are NOT already in the input context
- You need to find which document contains a specific value, schedule, or provision
- You need to look up IRC sections, Treasury Regulations, or state statutes via external search
- Context documents are insufficient and you need to locate additional sources

**Do NOT use this endpoint to read a document whose ID you already have.** That's a direct-access operation (download → parse). See `research/extraction` for the routing decision.

## Query Formulation

The index uses **semantic embeddings**. Write queries as natural-language questions — not keyword dumps.

| Pattern | Example |
|---|---|
| Entity-scoped question | `What [deduction type] did [Entity] claim on its [year] [state form]?` |
| Value lookup | `What was the total apportionment factor for [Entity] in [State] [year]?` |
| Statute lookup | `IRC section [XXX] [topic] requirements` |
| State conformity | `[State] conformity to federal [provision] [year]` |

**Bad queries** (keyword dumps — worse retrieval):
- `[Entity] [State] [form] [year] [deduction type] [schedule] workpaper`
- `"[Entity]" "[State]" "[year]" apportionment factor schedule`
- `tax deduction rules` (too vague)

## Query Sequencing

Run RAG queries **serially when the next query depends on previous results** — each follow-up should build on what prior chunks revealed. Run queries **in parallel when they target independent data points** (e.g., different entities, different jurisdictions, different document types with no shared context). Do not fire overlapping queries that search the same index with near-identical intent.

## Separate Internal vs External Intent

Never blend entity-specific terms with regulatory concepts in a single query. They search different indexes and mixing them degrades retrieval quality.

1. **Internal** (entity-scoped): Search client-uploaded documents — `What was [Entity]'s [State] apportionment factor for [year]?`
2. **External** (regulatory, only if needed): Search the tax regulation library — `Does [State] require the use of a single sales factor for apportionment?`

Choose the search tool whose scope matches your intent. If you need entity-specific data (tax returns, workpapers, filings), use the internal document search. If you need statutory or regulatory text (IRC, Treasury Regs, state statutes), use the external regulation search.

## Polling

If an async search response returns `"response": null`:
1. Retry **at most once**.
2. If still null, proceed with available information and record the gap in scratch pad `open_questions`.

Do not burn multiple rounds polling the same call.

## Retry Strategy

Each retry MUST vary at least one search axis (entity name form, document type, jurisdiction, time range, specificity level) — synonym swaps do not count.

**Max 5 total attempts per data point.** Choose the most promising axis to vary at each step based on what prior results revealed — there is no required order. Start targeted and broaden progressively when narrow queries fail.

**Stop early when:**
- You found the information you need
- The system explicitly states no matching documents exist
- Two consecutive responses return the same irrelevant chunks
- Further query variations are unlikely to surface new results

Record any unresolved gaps in `open_questions` and move on.

## Guardrails

- Never assert a value based solely on chunk text when the source file can be downloaded and parsed programmatically — chunks may be truncated or OCR-imprecise
- Do not repeat substantially similar queries
- Always record retrieval failures as gaps — do not silently skip missing data
- Never assert a value was "not filed" or "does not exist" based on retrieval failure alone. State: "The document was not located in the document store using [N] query variations."
- If statutory research has not been performed, do not include any statutory citations
- Cross-check that cited provisions are effective for the relevant tax year
