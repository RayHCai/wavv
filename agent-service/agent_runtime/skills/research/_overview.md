# Research Skills

> **TLDR:** Capabilities for finding information — both internal (client documents via MCP RAG) and external (tax law, statutory authority via MCP search). Activate when the task requires locating, retrieving, or verifying factual information.

## When to Activate

- Task requires finding specific documents, workpapers, or tax returns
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

Call MCP tools directly in your current execution step. Do NOT spawn a sub-agent just to perform searches or document lookups — that adds unnecessary round-trips and latency. Sub-agents are ONLY for tasks that require a distinctly different role (e.g. drafting a response letter after analysis is complete).

### Search Hygiene

Every tax document has four coordinates. Use them to construct precise queries:

1. **Entity name** — who filed it
2. **Jurisdiction + form type** — what they filed
3. **Tax year / period** — when
4. **Specific schedule or line item** — where on the return

Keep queries short and dimension-based. Broad multi-clause queries perform worse than focused ones.

### Graduated Retrieval Retry

Observe the classification tag on each RAG response:

| Tag | Meaning | Action |
|-----|---------|--------|
| *(no tag)* | Found — content is present | Use the result |
| `[RAG_PARTIAL]` | Related content exists but specific value not found | Retry up to 2× with different terminology |
| `[RAG_NOT_FOUND]` | Data is not in the system | Stop immediately, flag as gap |

After exhausting retries, STOP and record the gap via `update_evidence` → `add_gap`.
