# Research Skills

> **TLDR:** Capabilities for finding information — both internal (client documents via MCP RAG) and external (tax law, statutory authority via MCP search). Activate when the task requires locating, retrieving, or verifying factual information.

## Decision: Direct Access vs RAG Discovery

Before choosing a retrieval method, check what you already have:

| Situation | Method | Tools |
|-----------|--------|-------|
| Document IDs provided in input context | **Direct access** — download and parse the file | `mcp_get_document_ocr_download_url` → `download_file` → file tools |
| Need to find documents you don't have IDs for | **RAG discovery** — search the document store | `mcp_create_conversation` with targeted queries |

**NEVER use RAG (create_conversation) to look up a document whose ID you already have.** RAG is a search tool for discovering unknown documents. When you have the ID, go straight to download — it's faster, cheaper, and gives you the full file instead of chunks.

## When to Activate

- Task requires downloading and parsing documents whose IDs are provided (direct access)
- Task requires finding specific documents, workpapers, or tax returns (RAG discovery)
- Task requires looking up IRC sections, Treasury Regulations, or state statutes
- Task requires verifying facts against authoritative sources
- Plan steps reference `mcp_client` tools (search, create_conversation, chat)
- Context documents are insufficient and additional retrieval is needed

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Chat | `chat.md` | RAG conversations — internal document search and external regulatory research |

## Core Principles

### Direct Tool Calls, Not Sub-Agents

Call MCP tools directly in your current execution step. Do NOT spawn a sub-agent just to perform searches or document lookups — that adds unnecessary round-trips and latency. Sub-agents are ONLY for tasks that require a distinctly different specialization (e.g. drafting a response letter after analysis is complete).

### Search Hygiene

Frame queries as **natural-language questions or short declarative phrases**. The RAG index uses semantic embeddings, so conversational queries retrieve better than keyword dumps.

Every tax document has four coordinates — use them to scope your question, not as a keyword list:

1. **Entity name** — who filed it
2. **Jurisdiction + form type** — what they filed
3. **Tax year / period** — when
4. **Specific schedule or line item** — where on the return

### Retrieval Retry Strategy

Evaluate each RAG response yourself. If the response contains the information you need, use it directly. If the response is empty or unhelpful:

- Try different terminology (e.g. "state additions" vs "modifications")
- Try a broader scope (entity name only, without jurisdiction)
- Try a narrower scope (add specific schedule or line reference)
- Try a different tool if available (structured search vs chat)

Each retry MUST use a substantially different query — changing the search dimensions (entity, jurisdiction, form, period) or query structure. Simply rephrasing with synonyms is not sufficient.

If a response contains partial information, extract what IS present before retrying for the missing piece. After 2-3 failed attempts, STOP and record the gap via `update_evidence` → `add_gap`.

### Dollar-Amount Notices — Workpaper Investigation

When the task involves a notice that challenges a specific dollar amount (assessment, deficiency, proposed adjustment), execute this investigation sequence as a default step:

1. **Identify the challenged amount(s)** from the notice text. Record each in the evidence ledger.
2. **Search for the compliance workpaper or return schedule** that supports the reported amount:
   - Query: `What workpaper or schedule supports the [entity] [jurisdiction] [amount description] for [tax year]?`
   - If the workpaper is not found by name, search for the return form and schedule that would contain the relevant line item.
3. **Download and parse the workpaper programmatically**:
   - Resolve chunk IDs from RAG results to parent document IDs
   - Get the download URL via the document download tool
   - Download with `download_file`
   - Parse with `python3` or `extract_excel_data` to extract the component line items
4. **Trace the challenged amount to component line items**:
   - Identify which cells/lines sum to the challenged total
   - Record each component in the evidence ledger with cell references
   - If the workpaper total does not match the challenged amount, record the discrepancy
5. **Include the tracing in the response**: The calculation trail from workpaper components to the challenged total is primary evidence for the response.

This sequence applies even if the notice appears straightforward — the calculation trail is required for a substantive response.

### Source Document Enumeration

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

Record all discovered documents via `update_evidence` → `add_document_ref`, even if you do not download all of them. This creates a manifest of available evidence for the response.

### Gathering Additional Information

When pre-fetched context is insufficient, call the appropriate MCP tools directly. Each query should build on findings from prior queries.

### Chat / Conversation Tools

When using conversation/chat tools to query the RAG system, the response is usually returned inline. If a creation tool returns only an ID without a substantive response, YOU must call the corresponding retrieval tool (e.g., `get_conversation`) to fetch the result. The system does NOT poll automatically.

**Polling rules:**
1. After creating a conversation, do at least one OTHER useful tool call before polling for the result.
2. Poll at most 2 times. If the result is still empty after 2 polls, record a gap and move on.
3. Never poll the same ID more than twice — the data is either not available or the creation failed.

Evaluate the response content yourself to determine if it answers your question. If the response indicates no relevant information was found, do not retry — record the gap. If the response contains related but incomplete information, you may retry with a substantially different query.

### RAG Citation Investigation

Chat/RAG responses often contain citations in `[ID: <hex_id>]` format. These are references to source document chunks stored in the RAG system. **They are not resolved automatically** — you must investigate them yourself when needed.

**To investigate a citation:**
1. Look at your available MCP tools for a chunk or source retrieval tool (check tool names and descriptions for keywords like "chunk", "source", "retrieve").
2. Call that tool with the hex ID from the citation to get the full source text.
3. The chunk response may contain a parent document ID — use this to bridge to the downloadable file if you need the original document.

**When to resolve citations:**
- When you need to verify a specific claim or number from the RAG response
- When the RAG summary is too vague and you need the full context around a cited passage
- When you need to identify the source document for download and programmatic processing

**When NOT to resolve citations:**
- When the RAG response already contains sufficient detail for your needs
- When you are just confirming the existence of information (not extracting specifics)

**Bridging to the source file** (for programmatic processing like parsing Excel data):
1. Resolve the citation chunk to get the parent document ID.
2. Use the download URL tool to get a pre-signed URL for that document.
3. Call `download_file` with that URL to retrieve the file.
4. Use the appropriate local file tool to process the downloaded file.
