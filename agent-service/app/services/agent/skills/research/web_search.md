# Research / Web Search
> **TLDR:** Search the open web for information not available through MCP retrieval tools. Use Brave Search API to find and fetch content from authoritative sources.

## When to Activate
- Information is not available through MCP retrieval (internal document store or external regulatory index)
- Task requires recent legislation, guidance, or public information not yet indexed in MCP
- Task involves general public information, current events, or non-document-specific research
- MCP retrieval returned no results and the information may exist on the open web

## When NOT to Activate
- **Pure tax law research** available through MCP external regulatory search (IRC sections, Treasury Regulations, state statutes) — use MCP retrieval first
- **Client-specific documents** (returns, workpapers, filings) — always use MCP internal search
- **Specific document lookups** — use MCP retrieval, not web search

## Tool Pipeline: Search → Fetch → Classify

### Step 1: Formulate Domain-Aware Queries
Do NOT use generic keyword searches. Formulate targeted queries using these patterns:

| Query type | Strategy | Example |
|---|---|---|
| Statute/code lookup | `site:` targeted to primary authority | `site:law.cornell.edu/uscode/text/26 "section 168(k)"` |
| IRS guidance | IRS domain + document type | `site:irs.gov notice 2024-XX bonus depreciation` |
| State-specific | State DOR domain + topic | `site:tn.gov/revenue franchise excise tax LLC` |
| Recent guidance | IRS + professional analysis | `IRS notice bonus depreciation 2026` then `KPMG bonus depreciation analysis` |
| Explanatory | Professional firm analysis | `PwC tax insights passthrough entity election` |

Use `web_search` with `site_filter` parameter for targeted domain searches. Use `freshness` parameter for time-sensitive queries (e.g., `freshness: "year"` for recent legislation).

Fire 2-3 targeted searches per question, not one broad search. For example, for "What is the TN franchise tax rate?":
1. `web_search(query="franchise tax rate", site_filter="tn.gov/revenue")`
2. `web_search(query="Tennessee franchise excise tax rate 2026")`

### Step 2: Fetch and Extract Content
Use `web_fetch` to retrieve full content from the most promising search results:
- Fetch Tier 5 sources (government, primary authority) first
- Fetch Tier 3 sources (Big 4, law firms) for analysis and explanation
- Use `extract_pdf_links=true` on government landing pages — the actual guidance is often in a linked PDF
- If `web_fetch` returns thin content with PDF links, fetch the PDF link directly

### Step 3: Deep Dive with Site Traversal
Use `site_traverse` only when:
- A landing page links to deeper content you need (e.g., state DOR overview → specific guidance)
- You need to explore multiple related pages on a single domain
- A single fetch returned a table of contents or index page

Set `content_keywords` to avoid fetching irrelevant pages. Set `url_pattern` to stay within relevant site sections.

## Source Credibility (ranked highest to lowest)
- **Primary authority**: IRS, Treasury, Tax Court, Congress.gov, GovInfo, Cornell LII — controlling when available
- **Official government**: State DOR/tax agency sites
- **Professional analysis**: Big 4, major law firms, AICPA, Tax Foundation
- **Reputable secondary**: Bloomberg Tax, Tax Notes, JD Supra
- **Unregistered sources**: Require corroboration from a higher-ranked source

Always prefer higher-ranked sources. If a secondary source contradicts primary authority, go with primary authority unless the secondary source is demonstrably more recent (and explain the discrepancy).

## PDF Discovery
Government sites (IRS, state DORs) frequently serve guidance as PDFs behind HTML landing pages. When you fetch an HTML page from a government site:
1. Always set `extract_pdf_links=true`
2. If the page content is thin (index/overview) but PDF links exist, fetch the most relevant PDF
3. Common patterns: "Publication", "Bulletin", "Guidance", "Full Text", "Download" link text

## Guardrails
- Never present web search results as internal document findings
- Always attribute web-sourced information to its source
- If web search returns no authoritative results, say so — do not generate from weak sources
- Record all web findings in scratch pad `extracted_values` with source URLs
- Log open questions when web search is inconclusive
