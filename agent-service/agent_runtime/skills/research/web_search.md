# Research / Web Search
> **TLDR:** Search the open web for regulatory, statutory, and public tax information using Brave Search API, then fetch and extract content from authoritative sources.

## When to Activate
- Task asks about current tax law, regulations, or statutory provisions
- Query references IRC sections, Treasury Regulations, Revenue Rulings/Procedures
- Task involves state-specific tax rules, filing deadlines, nexus thresholds, or penalty structures
- Information is not available in the internal document store (MCP RAG returns no results)
- Task explicitly asks about "the law," "current rules," or references recent legislation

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

## Source Credibility Tiers
- **Tier 5** (score 1.0): IRS, Treasury, Tax Court, Congress.gov, GovInfo, Cornell LII — primary authority
- **Tier 4** (score 0.8): State DOR/tax agency sites — official government
- **Tier 3** (score 0.6): Big 4, major law firms, AICPA, Tax Foundation — professional analysis
- **Tier 2** (score 0.4): Bloomberg Tax, Tax Notes, JD Supra — reputable secondary
- **Tier 1** (score 0.2): Unregistered sources — require corroboration

Always prefer higher-tier sources. If a Tier 2 source says something different from a Tier 5 source, go with Tier 5 unless the Tier 2 source provides more recent information (and explain the discrepancy).

## PDF Discovery
Government sites (IRS, state DORs) frequently serve guidance as PDFs behind HTML landing pages. When you fetch an HTML page from a government site:
1. Always set `extract_pdf_links=true`
2. If the page content is thin (index/overview) but PDF links exist, fetch the most relevant PDF
3. Common patterns: "Publication", "Bulletin", "Guidance", "Full Text", "Download" link text

## Budget Constraints
- **Max 5 `web_search` calls** per task — formulate queries carefully
- **Max 8 `web_fetch` calls** per task — prioritize high-credibility sources
- **Max 2 `site_traverse` calls** per task — use only when needed
- Prefer `web_fetch` over `site_traverse` when you know the exact URL

## Guardrails
- Never present web search results as internal document findings
- Always attribute web-sourced information to its source
- If web search returns no authoritative results, say so — do not generate from weak sources
- Record all web findings in scratch pad `extracted_values` with source URLs
- Log open questions when web search is inconclusive
