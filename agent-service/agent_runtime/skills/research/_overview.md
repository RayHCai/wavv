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
| Company Knowledge | `company_knowledge.md` | Searching internal document store for client-specific data |
| MCP Search | `mcp_search.md` | External tax law research and statutory authority lookup |

## Core Principles

### Direct Tool Calls, Not Sub-Agents

Call MCP tools directly in your current execution step. Do NOT spawn a sub-agent just to perform searches or document lookups — that adds unnecessary round-trips and latency. Sub-agents are ONLY for tasks that require a distinctly different specialization (e.g. drafting a response letter after analysis is complete).

### Search Hygiene

Every tax document has four coordinates. Use them to construct precise queries:

1. **Entity name** — who filed it
2. **Jurisdiction + form type** — what they filed
3. **Tax year / period** — when
4. **Specific schedule or line item** — where on the return

Keep queries short and dimension-based. Broad multi-clause queries perform worse than focused ones.

### Retrieval Retry Strategy

Evaluate each RAG response yourself. If the response contains the information you need, use it directly. If the response is empty or unhelpful:

- Try different terminology (e.g. "state additions" vs "modifications")
- Try a broader scope (entity name only, without jurisdiction)
- Try a narrower scope (add specific schedule or line reference)
- Try a different tool if available (structured search vs chat)

Each retry MUST use a substantially different query — changing the search dimensions (entity, jurisdiction, form, period) or query structure. Simply rephrasing with synonyms is not sufficient.

If a response contains partial information, extract what IS present before retrying for the missing piece. After 2-3 failed attempts, STOP and record the gap via `update_evidence` → `add_gap`.

### Gathering Additional Information

When pre-fetched context is insufficient, call the appropriate MCP tools directly. Each query should build on findings from prior queries.

### Chat / Conversation Tools

When using conversation/chat tools to query the RAG system, the response will be returned when ready. If a creation tool returns only an ID without a substantive response, the system will automatically poll the corresponding retrieval tool — you will receive the completed response directly.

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
