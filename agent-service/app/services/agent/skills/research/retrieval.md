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

## Decision: Direct Access vs RAG Discovery

| Situation | Method | Why |
|-----------|--------|-----|
| Document IDs provided in input context | **Direct access** — download and parse | Faster, cheaper, full file content |
| Need to find documents you don't have IDs for | **RAG discovery** — search the document store | Only option for unknown documents |
| RAG already identified a document by name/ID | **Pivot to direct access** | RAG returns truncated chunks, not full files |

**NEVER use RAG to look up a document whose ID you already have.** This is the #1 retrieval budget waste pattern.

## When to Use RAG

- You need to **discover** documents whose IDs are NOT already in the input context
- You need to find which document contains a specific value, schedule, or provision
- You need to look up IRC sections, Treasury Regulations, or state statutes via external search
- Context documents are insufficient and you need to locate additional sources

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

## Retrieval Protocol: Read → Gap → Pivot (max 3 rounds)

Each information need gets at most **3 retrieval rounds**. Each round follows the same discipline:

### After every retrieval, immediately do:
1. **Read every returned chunk** — do not skim or skip low-scored chunks
2. **Record in scratch pad** what data was found (values, document names, form references)
3. **Identify the gap** — what specific information is still missing?
4. **Diagnose the gap source** — where does the missing data likely live? (different document type, different entity, federal vs state, workpaper vs filed return)

### Formulate the next query to target the GAP, not rephrase the original question

The most common failure mode: the agent finds the *question* (e.g., a state form showing "Other Deductions: $290M" on Line 18) but not the *answer* (the breakdown of that $290M into component deductions like FDII, Section 250, Section 78). These live in completely different documents.

**Scope pivot examples:**
| Round | Found | Missing | Next query targets |
|-------|-------|---------|--------------------|
| 1 | CT-1120CU showing $290M "Other Deductions" | Breakdown of the $290M | Federal compliance workpapers, Schedule C deductions |
| 2 | Federal return with FDII deduction line | Section 78 gross-up component | State compliance workpapers, foreign tax workpapers |
| 3 | Workpaper with full breakdown | Nothing — data complete | Stop |

### Exact value extraction
When retrieval results are materialized to a workspace JSON file, use Python to read the full chunk content for exact dollar amounts, line references, or form field values. The chunk digest shows snippets — Python gives you the complete text.

### Stop conditions
- All required data is found
- 3 rounds exhausted — record remaining gaps in `open_questions` and proceed
- Two consecutive rounds return the same documents (index doesn't have the data)

### Anti-patterns (will waste rounds)
- Rephrasing the same question with synonyms ("CT other deductions" → "Connecticut additional deductions")
- Adding/removing entity name variants without changing the document type scope
- Querying for more detail from a document you already found chunks from — download it instead

## Domain-Specific Retrieval

For specialized document types, load the relevant domain skill:
- **Tax documents** → `tax/document_retrieval` (naming conventions, fallback ladder)
- **Statutory/regulatory** → use the external regulatory search tool (citation verification)

## Guardrails

- Never assert a value based solely on chunk text when the source file can be downloaded and parsed programmatically — chunks may be truncated or OCR-imprecise
- Do not repeat substantially similar queries
- Always record retrieval failures as gaps — do not silently skip missing data
- Never assert a value was "not filed" or "does not exist" based on retrieval failure alone. State: "The document was not located in the document store using [N] query variations."
- If statutory research has not been performed, do not include any statutory citations
- Cross-check that cited provisions are effective for the relevant tax year
