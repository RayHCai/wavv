# RAG Chat

> **TLDR:** Use MCP conversation tools to search the document store (internal) or look up regulatory/statutory knowledge (external). One query at a time, natural-language questions, verify search mode in response.

## When to Activate

- You need to find documents whose IDs are NOT already provided in the input context
- You need to look up IRC sections, Treasury Regulations, state statutes, or other authoritative references
- Plan steps reference `mcp_client` tools (search, create_conversation, chat)
- Context documents are insufficient and additional retrieval is needed

## IMPORTANT — Direct Access First

If document IDs are already provided in the input context, **do NOT use RAG**. Instead:
1. Get the download URL via the OCR/document download tool
2. Download the file with `download_file`
3. Parse it with the appropriate file tool (`extract_excel_data`, `python3`, etc.)

RAG (`create_conversation`) is ONLY for discovering documents whose IDs you don't have. Using RAG on a known document ID wastes budget and returns chunked approximations instead of full file content.

## Document Retrieval Strategy

The organization's document store is the single source of truth. If a notice references a prior return, workpaper, or schedule, assume the supporting document EXISTS and pursue retrieval through progressively broader searches until found.

### Tier 1 — Targeted Search
Query by specific form, entity name, line item, or dollar amount.
Example: `What [deduction type] did [Entity] claim on its [year] [state form]?`

### Tier 2 — Jurisdiction + Year Sweep
If Tier 1 does not surface supporting detail, broaden to ALL documents for the jurisdiction and tax year. Multi-state workpapers, apportionment schedules, and binder-level computations often contain state-specific data in columns or tabs rather than as standalone documents.
Example: `What workpapers or schedules exist for [State] [year]?` or `all tax documents [State] [year]`

### Tier 3 — Entity Group / Binder Traversal
Extract the combined group name, binder code, or parent entity from documents already retrieved, then search by those identifiers. Combined groups often use internal abbreviations that differ from legal entity names.
Example: `What documents are associated with binder [binder ID]?` or `all filings for the [entity group] [year]`

### Key principle
Do NOT conclude that supporting documentation is missing until all three tiers have been exhausted. A failed Tier 1 search almost always means a metadata mismatch, not a missing document.

## Query Formatting

The RAG index uses **semantic embeddings**, so write queries as natural-language questions or short declarative phrases — not keyword dumps.

**Good queries:**
- `What [deduction type] did [Entity] claim on its [year] [state form]?`
- `What was the total apportionment factor for [Entity] in [State] [year]?`
- `IRC section [XXX] [topic] requirements`
- `[State] conformity to federal [provision] [year]`

**Bad queries (keyword dumps — worse retrieval):**
- `[Entity] [State] [form] [year] [deduction type] [schedule] workpaper` (too many terms crammed together)
- `"[Entity]" "[State]" "[year]" apportionment factor schedule` (quoted keyword dump)
- `tax deduction rules` (too vague, no specificity)

## One Query at a Time

Never fire multiple `mcp_create_conversation` calls in the same turn. Send one, wait for the response, then decide whether a follow-up is needed based on what came back.

- This avoids duplicate/overlapping searches that waste budget
- It lets you refine the second query using information from the first result
- Each follow-up should build on the previous response, not repeat it

## Separate Internal vs External Intent

If you need both internal document search and external regulatory research, make them **clearly distinct queries**. Never blend entity-specific terms with regulatory concepts in a single query.

**Correct approach:**
1. **Internal first** (narrow, entity-scoped): `What was [Entity]'s [State] apportionment factor for [year]?`
2. **External second** (regulatory/legal, only if needed): `Does [State] require the use of a single sales factor for apportionment?`

**Wrong approach:**
- `[Entity] [State] apportionment factor IRC [section] single sales factor [year]` — this mixes entity data with regulatory concepts and retrieves neither well.

## Verify externalSearchEnabled

After creating a conversation, check that the response confirms the search mode you requested:

- If you intended **internal search** (document discovery), confirm the response is drawing from the document store.
- If you intended **external search** (regulatory/statutory lookup), check that `externalSearchEnabled` is `true` in the response. If it shows `false`, flag it as a gap or retry with the external-search parameter explicitly set.

Do not silently proceed if the search mode doesn't match your intent.

## Polling Behavior

If `mcp_get_conversation` returns `"response": null`:
1. Retry **at most once**.
2. If still null, proceed with available information and record the gap via `update_evidence` → `add_gap`.

Do not burn 4+ rounds polling the same call. One retry is the maximum.

## Citations

RAG responses often contain citations in `[ID: <hex_id>]` format. These are references to source document chunks stored in the RAG system. **They are not resolved automatically** — you must investigate them yourself when needed.

**To investigate a citation:**
1. Look at your available MCP tools for a chunk or source retrieval tool (check tool names and descriptions for keywords like "chunk", "source", "retrieve").
2. Call that tool with the hex ID from the citation to get the full source text.
3. The chunk response may contain a parent document ID — use this to bridge to the downloadable file if you need the original document.

**Resolution requirement by task type:**

- **Dollar-amount tasks** (notice responses, reconciliations, any task involving challenged amounts): Chunk resolution is MANDATORY. Every chunk ID from a RAG response that references financial data MUST be resolved to its parent document, which MUST then be downloaded and parsed programmatically. Do NOT rely on RAG chunk text for dollar amounts — the chunks may be truncated or OCR-imprecise.

- **All other tasks**: Resolve citations when you need to verify a specific claim or number, when the RAG summary is too vague, or when you need the source document for download and programmatic processing. Skip resolution only when the RAG response already contains sufficient detail and you are confirming existence of information (not extracting specifics).

**Bridging to the source file** (for programmatic processing like parsing Excel data):
1. Resolve the citation chunk to get the parent document ID.
2. Use the download URL tool to get a pre-signed URL for that document.
3. Call `download_file` with that URL to retrieve the file.
4. Use the appropriate local file tool to process the downloaded file.

## Post-RAG Triage

After EVERY RAG conversation response — even ones that did not contain the specific artifact you were seeking — perform a triage extraction pass:

1. **Dollar amounts**: Scan the response for any numeric values with currency context. Record each via `update_evidence` → `add_entry` with source attribution to the conversation.
2. **Entity names**: Capture all taxpayer names, agency names, and counterparty names mentioned.
3. **Line references**: Note any schedule/line/form references (e.g., "[Schedule], Line [N]", "[state form], page [N]").
4. **Chunk IDs**: Record all `[ID: <hex>]` citations in your scratch pad — these are your bridge to source documents.
5. **Document references**: Note any document names, filing dates, or document IDs mentioned in the response.

Record these findings in your scratch pad immediately via `scratch_pad` → `append`. Then decide whether to:
- Resolve chunk IDs to source documents (see Citations section above)
- Pursue follow-up queries based on discovered entity/document names
- Record the findings in the evidence ledger if they map to output fields

**Why this matters**: RAG responses often contain valuable incidental data — a query for a workpaper may return a conversation mentioning the exact dollar amount from a different source. Dismissing a response because it did not contain your target keyword wastes this data.

## External Search & Research

For regulatory and statutory knowledge — not client data. Use external search when:
- You need to know what a specific IRC section requires
- You need to determine if a state conforms to or decouples from a federal provision
- You need the text of a specific Treasury Regulation or Revenue Procedure
- A notice cites a code section you need to interpret

**How to use:**
1. Frame queries as specific legal questions (e.g. `What are the safe harbor requirements under Treasury Regulation 1.199A-1?`)
2. Check the MCP tool listing for the chat tool's external-search input parameter and set it accordingly
3. Verify `externalSearchEnabled` is `true` in the response (see above)

**Validation:**
- Confirm the IRC section / regulation number is correctly cited
- Verify the provision applies to the relevant tax year (statutes change between years)
- Record the citation in your evidence with the specific section number

**Guardrails:**
- Only cite IRC sections, Treasury Regulations, Revenue Procedures, or state-equivalent statutes that are explicitly returned by a research tool in this session
- Do NOT answer tax law questions from general knowledge alone — always ground answers in retrieved results

## Retry Strategy

Each retry MUST use a **substantially different query** — changing the search dimensions (entity name form, jurisdiction format, document type, date range) or rephrasing the question entirely. Simply swapping synonyms does not count.

### Phase 1 — Reword (max 3 attempts per question)

| Attempt | Strategy |
|---------|----------|
| 1st | Primary query (natural-language question) |
| 2nd (if insufficient) | Reformulate — different question angle, swap entity name form, change document type term |
| 3rd (if still insufficient) | Broaden — drop a constraint (e.g. remove jurisdiction, widen date range) |

**After 3 rewording attempts that all return no useful information, STOP rewording.** Do not continue rephrasing the same question — the system does not have the data in the form you are requesting.

### Phase 2 — Broaden (only if Phase 1 failed)

If 3 rewordings produced nothing useful, you may attempt **at most 2** broadened queries. Each broadened query must:
- Preserve the **core intent** of the original question (same data point, same entity, same general topic)
- Expand exactly one search dimension per attempt — do not change the fundamental meaning

| Broadening attempt | Example dimension to expand |
|--------------------|-----------------------------|
| 4th (1st broadening) | Expand jurisdiction: search neighboring states, federal-level, or "all states" instead of a single state |
| 5th (2nd broadening) | Expand time range: widen to adjacent tax years, or remove the year constraint entirely |

Other valid broadening dimensions (one per attempt):
- Entity scope: search parent company, combined group, or affiliated entities instead of a single subsidiary
- Document type: search for any document mentioning the data point, not just the specific form/schedule
- Specificity: ask for the general topic area instead of the exact line item

**Hard stop after Phase 2.** If 5 total attempts (3 rewords + 2 broadenings) produce no useful information, record the gap via `update_evidence` → `add_gap` and move on. Do not invent further query variations.

### Early termination

If a response clearly indicates the information is not in the system, **stop immediately** — do not exhaust remaining attempts. Signs of early termination:
- The system explicitly states no matching documents exist
- Two consecutive responses return the same irrelevant results despite substantially different queries
- The response covers a different entity/jurisdiction/year with no path to the target data

## Budget Constraints

- Max 10 `create_conversation` calls per full attempt
- Max 15 total MCP calls per step (all types combined)

Use these budgets wisely. Precise, natural-language queries on the first attempt save budget for downstream work.

## Tools Required

- `mcp_client` — RAG conversations (internal document search + external regulatory search)
- `download_file` — fetch files discovered via search results
- `python3` / `extract_excel_data` — programmatic verification of downloaded files

## Guardrails

- Never assert a value based solely on RAG chunk content when the original file can be downloaded and inspected programmatically
- Do not repeat substantially similar queries — the system detects near-duplicates and returns cached results. Formulate genuinely different queries when retrying.
- Always record search failures as gaps — do not silently skip missing data
- Never assert a value was "not filed" or "does not exist" based on search failure alone. The document may exist under a different name or index entry. State: "The document was not located in the document store using [N] query variations."
- If tax research has not been performed, do not include any statutory citations
- Cross-check that cited provisions are effective for the relevant tax year — tax law changes between years
