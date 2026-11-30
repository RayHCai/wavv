# Research / Web Search
> **TLDR:** Search the open web for information not available through MCP retrieval tools. Unified pipeline: identify sources → formulate queries → targeted search & fetch → cross-validate → synthesize.

## When to Activate
- Information is not available through MCP retrieval (internal document store or external regulatory index)
- Task requires recent legislation, guidance, or public information not yet indexed in MCP
- Task involves general public information, current events, or non-document-specific research
- MCP retrieval returned no results and the information may exist on the open web

## When NOT to Activate
- **Pure tax law research** available through MCP external regulatory search (IRC sections, Treasury Regulations, state statutes) — use MCP retrieval first
- **Client-specific documents** (returns, workpapers, filings) — always use MCP internal search
- **Specific document lookups** — use MCP retrieval, not web search
- **Highly specific dollar amounts from client filings** — use MCP internal retrieval

## Phase 1: Source Identification

Before searching, determine WHERE to look:

1. **Identify the jurisdiction**: Federal? Specific state(s)? Multi-state?
2. **Identify the topic area**: Income tax, sales tax, employment tax, excise tax, property tax?
3. **Identify the document type needed**: Statute text, regulation, guidance, form instructions, professional analysis?
4. **Select target sources** based on the above:
   - Statute lookup → Cornell LII, GovInfo, state code sites
   - IRS guidance → irs.gov (notices, revenue procedures, publications)
   - State rules → State DOR site (use `site:` filter)
   - Professional analysis → Big 4 publications, Tax Foundation

## Phase 2: Formulate Queries & Targeted Search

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

After each search, evaluate results before fetching:
- Does the title/description match what we need?
- Is the domain from a known credible source?
- Is the date recent enough?

## Phase 3: Fetch, Extract & Deep Dive

Use `web_fetch` to retrieve full content from the top 3-5 search results, prioritizing by credibility:
- Fetch primary authority sources (government) first
- Fetch professional analysis (Big 4, law firms) for interpretation
- Use `extract_pdf_links=true` on government landing pages — the actual guidance is often in a linked PDF
- If `web_fetch` returns thin content with PDF links, fetch the PDF link directly

**Deep dive when needed:**
- **Thin content + PDF links** → Fetch the PDF (government sites frequently serve guidance as PDFs)
- **Index/landing page** → Use `site_traverse` with keywords to find the substantive page
- **Partial answer** → Reformulate and search again with more specific terms
- **Complete answer from primary authority** → Move to Phase 4

Use `site_traverse` only when a landing page links to deeper content, you need multiple related pages from a single domain, or a fetch returned a table of contents.

## Phase 4: Cross-Validation & Synthesis

Before producing output:

1. Check if primary authority was found. If not, note this limitation.
2. Check for conflicts between sources. Surface any disagreements.
3. Check recency — are the sources current? Note if rules may have changed.
4. Synthesize following the `research/web_synthesis` skill guidance.
5. Record all findings in scratch pad `extracted_values` with source URLs.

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
- Always complete the full pipeline: identify sources → search → fetch → validate → synthesize
- Never skip Phase 4 (cross-validation) — always check for conflicts and recency
- If web search yields nothing useful after 3 searches, stop and report the gap
- Never present web search results as internal document findings
- Always attribute web-sourced information to its source
- Do not mix web-sourced regulatory information with internal client data without clear labeling
- If web search returns no authoritative results, say so — do not generate from weak sources
- Record all web findings in scratch pad `extracted_values` with source URLs
- Log open questions when web search is inconclusive
