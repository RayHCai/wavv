# Research Skills

> **TLDR:** Capabilities for finding information — both internal (client documents via MCP RAG) and external (tax law, statutory authority via MCP search). Activate when the task requires locating, retrieving, or verifying factual information.

## Decision: Direct Access vs RAG Discovery

Before choosing a retrieval method, check what you already have:

| Situation | Method | Approach |
|-----------|--------|----------|
| Document IDs provided in input context | **Direct access** — download and parse the file | Get the document's download URL → `download_file` → file tools |
| Need to find documents you don't have IDs for | **RAG discovery** — search the document store | Use the appropriate semantic search tool with targeted queries |

**NEVER use RAG to look up a document whose ID you already have.** RAG is a search tool for discovering unknown documents. When you have the ID, go straight to download — it's faster, cheaper, and gives you the full file instead of chunks.

## When to Activate

- Task requires downloading and parsing documents whose IDs are provided (direct access)
- Task requires finding specific documents, workpapers, or tax returns (RAG discovery)
- Task requires looking up IRC sections, Treasury Regulations, or state statutes
- Task requires verifying facts against authoritative sources
- Plan steps involve document search, retrieval, or download operations
- Context documents are insufficient and additional retrieval is needed

## Available Sub-Skills

| Sub-Skill | File | Purpose |
|-----------|------|---------|
| Chunk Retrieval | `retrieval.md` | Query the RAG index — returns chunk arrays from internal documents or external regulatory indexes |
| Chunk Extraction | `extraction.md` | Scan returned chunks for values, assess confidence, decide whether to download source files |
| Web Search | `web_search.md` | Search the open web for regulatory, statutory, and public tax information |
| Web Synthesis | `web_synthesis.md` | Combine web findings into cited, credibility-weighted answers |

**Pipeline**: retrieval → extraction → (download if needed) → synthesis

## Document Handling Strategy

### Access Methods

1. **Understanding document content** → Use MCP OCR / document-reading tools.
2. **Manipulating or producing a file** → Download the file, then use local file tools.
3. **Processing Docling JSON** → Extract only the "text" field values. Never print raw Docling JSON.

### OCR Quality Checks

After receiving OCR text, check for truncation (starts mid-word, ends mid-sentence, suspiciously short). If truncated, note it in `open_questions` and try alternative access methods.

## Core Principles

### Direct Tool Calls, Not Sub-Agents

Call MCP tools directly in your current execution step. Do NOT spawn a sub-agent just to perform searches or document lookups — that adds unnecessary round-trips and latency. Sub-agents are ONLY for tasks that require a distinctly different specialization (e.g. drafting a response letter after analysis is complete).

## Dollar-Amount Notices — Workpaper Investigation

When the task involves a notice that challenges a specific dollar amount (assessment, deficiency, proposed adjustment), execute this investigation sequence as a default step:

1. **Identify the challenged amount(s)** from the notice text. Record each in the scratch pad `extracted_values`.
2. **Search for the compliance workpaper or return schedule** that supports the reported amount:
   - Query: `What workpaper or schedule supports the [entity] [jurisdiction] [amount description] for [tax year]?`
   - If the workpaper is not found by name, search for the return form and schedule that would contain the relevant line item.
3. **Download and parse the workpaper programmatically**:
   - Resolve chunk IDs from RAG results to parent document IDs
   - Get the download URL via the document download tool
   - Download with `download_file`
   - Parse with `excel_inspect` + `excel_read_range` (or `python3` with `excel_structure`) to extract the component line items
4. **Trace the challenged amount to component line items**:
   - Identify which cells/lines sum to the challenged total
   - Record each component in the scratch pad `extracted_values` with cell references
   - If the workpaper total does not match the challenged amount, record the discrepancy
5. **Include the tracing in the response**: The calculation trail from workpaper components to the challenged total is primary evidence for the response.

This sequence applies even if the notice appears straightforward — the calculation trail is required for a substantive response.

## Source Document Enumeration

After analyzing the notice and identifying challenged items, enumerate what other documents exist for this taxpayer/entity/period:

1. **Query the document store** for all documents associated with the entity and tax period:
   - `What documents are available for [entity] for tax year [year]?`
   - `What [jurisdiction] filings exist for [entity]?`
2. **Identify which documents are relevant** to the challenged items:
   - Filed return (the return under examination)
   - Supporting schedules referenced by the notice
   - Federal forms referenced by a state notice (e.g., the corresponding federal return when a state notice challenges conformity)
   - Prior-year returns if the notice involves carryforward amounts
3. **Download relevant documents** proactively:
   - Do not wait until you "need" a specific value — download and parse the filed return and primary supporting schedules early. They are almost always needed.
   - Budget: allocate 2-3 download cycles for document enumeration. If the document store has many files, prioritize the filed return and the schedule most directly related to the challenged item.

Record all discovered documents in the scratch pad `extracted_values` section (e.g., `available_docs: document_name (ID: xxx)`), even if you do not download all of them. This creates a manifest of available evidence for the response.

## Gathering Additional Information

When pre-fetched context is insufficient, call the appropriate MCP tools directly. Each query should build on findings from prior queries.

## RAG Search Mechanics

### Search Scopes

Choose the search scope that matches your intent:
- **Internal documents** — client-uploaded tax returns, workpapers, schedules, filings
- **External regulations** — IRC sections, Treasury Regulations, state statutes, regulatory guidance
- **Project data** — project management context, task details, engagement information

Never blend internal (entity-specific) and external (regulatory) queries in a single search — they target different indexes and mixing degrades results.

### Async Responses

If a search tool returns only an ID without content, call the corresponding retrieval tool to fetch the result.

**Polling rules:**
1. After initiating a search, do at least one OTHER useful tool call before polling.
2. Poll at most 2 times. If still empty, record a gap and move on.

After every chunk response, run the extraction pass defined in `research/extraction`. The extraction skill handles chunk scanning, confidence assessment, citation resolution, and the download-vs-extract routing decision.
