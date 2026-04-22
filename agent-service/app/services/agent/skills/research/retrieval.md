# Research / Chunk Retrieval
> **TLDR:** Use MCP conversation tools to retrieve document chunks from the internal store or external regulatory indexes. The endpoint returns chunk arrays — not full documents. Treat every call as a retrieval operation that produces raw chunks requiring downstream extraction.

## What the Endpoint Returns

`mcp_create_conversation` is a **chunk retrieval endpoint**. It queries a semantic index and returns an array of ranked chunks. Each chunk contains:

- **Text content** — a passage extracted from a source document (may be OCR'd, may be truncated mid-sentence)
- **Chunk ID** — hex identifier in `[ID: <hex>]` format, resolvable to the parent document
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

## One Query at a Time

Never fire multiple `mcp_create_conversation` calls in the same turn.

- Avoids duplicate/overlapping retrievals that waste budget
- Lets you refine the next query using chunk content from the previous response
- Each follow-up should build on what the previous chunks revealed

## Separate Internal vs External Intent

Never blend entity-specific terms with regulatory concepts in a single query. They hit different indexes and mixing them degrades retrieval quality.

1. **Internal** (entity-scoped): `What was [Entity]'s [State] apportionment factor for [year]?`
2. **External** (regulatory, only if needed): `Does [State] require the use of a single sales factor for apportionment?`

## Verify Search Mode

After creating a conversation, confirm the response matches your intended search mode:

- **Internal retrieval**: response draws from the document store
- **External retrieval**: `externalSearchEnabled` is `true` in the response

If the mode doesn't match your intent, flag it as a gap or retry with the external-search parameter explicitly set.

## Polling

If `mcp_get_conversation` returns `"response": null`:
1. Retry **at most once**.
2. If still null, proceed with available information and record the gap in scratch pad `open_questions`.

Do not burn multiple rounds polling the same call.

## Retry Strategy

Each retry MUST use a **substantially different query** — not synonym swaps.

### Phase 1 — Reword (max 3 attempts)

| Attempt | Strategy |
|---|---|
| 1st | Primary query (natural-language question) |
| 2nd | Reformulate — different question angle, swap entity name form, change document type term |
| 3rd | Broaden — drop a constraint (e.g. remove jurisdiction, widen date range) |

### Phase 2 — Broaden (max 2 attempts, only if Phase 1 failed)

Expand exactly one search dimension per attempt: jurisdiction, time range, entity scope, document type, or specificity level.

**Hard stop after 5 total attempts.** Record the gap and move on.

### Early Termination

Stop immediately if:
- The system explicitly states no matching documents exist
- Two consecutive responses return the same irrelevant chunks
- Chunks cover a different entity/jurisdiction/year with no path to the target

## Budget Constraints

- Max **10** `create_conversation` calls per full attempt
- Max **15** total MCP calls per step (all types combined)

## Guardrails

- Never assert a value based solely on chunk text when the source file can be downloaded and parsed programmatically — chunks may be truncated or OCR-imprecise
- Do not repeat substantially similar queries
- Always record retrieval failures as gaps — do not silently skip missing data
- Never assert a value was "not filed" or "does not exist" based on retrieval failure alone. State: "The document was not located in the document store using [N] query variations."
- If statutory research has not been performed, do not include any statutory citations
- Cross-check that cited provisions are effective for the relevant tax year
