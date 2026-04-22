# Strategy / Web Research Methodology
> **TLDR:** Structured methodology for web-based tax research — identify sources, search targeted, extract content, cross-validate, synthesize with citations.

## When to Activate
- Task classified as `research` and requires external (non-internal) information
- Planner includes `research/web_search` in skill_load_order
- Query router returns `web` or `hybrid`

## Four-Phase Methodology

### Phase 1: Source Identification
Before searching, determine WHERE to look:

1. **Identify the jurisdiction**: Federal? Specific state(s)? Multi-state?
2. **Identify the topic area**: Income tax, sales tax, employment tax, excise tax, property tax?
3. **Identify the document type needed**: Statute text, regulation, guidance, form instructions, professional analysis?
4. **Select target sources** based on the above:
   - Statute lookup → Cornell LII, GovInfo, state code sites
   - IRS guidance → irs.gov (notices, revenue procedures, publications)
   - State rules → State DOR site (use `site:` filter)
   - Professional analysis → Big 4 publications, Tax Foundation

### Phase 2: Targeted Search
Execute 2-3 searches per question, narrowing progressively:

**Search 1**: Primary authority — `site:` targeted to the most authoritative source
**Search 2**: Professional analysis — broader search for expert interpretation
**Search 3** (if needed): Temporal/recent — add year filter for recent changes

After each search, evaluate results before fetching:
- Does the title/description match what we need?
- Is the domain from a known credible source?
- Is the date recent enough?

Fetch the top 3-5 results, prioritizing by credibility tier.

### Phase 3: Deep Dive
After initial fetch, decide if deeper extraction is needed:

- **Thin content + PDF links** → Fetch the PDF (government sites frequently serve guidance as PDFs)
- **Index/landing page** → Use `site_traverse` with keywords to find the substantive page
- **Partial answer** → Reformulate and search again with more specific terms
- **Complete answer from primary authority** → Move to Phase 4

### Phase 4: Cross-Validation and Synthesis
Before producing output:

1. Check if primary authority was found (Tier 5). If not, note this limitation.
2. Check for conflicts between sources. Surface any disagreements.
3. Check recency — are the sources current? Note if rules may have changed.
4. Synthesize findings following the `research/web_synthesis` skill guidance.
5. Record all findings in scratch pad `extracted_values` with source URLs.

## Budget Allocation for Web Research

| Task complexity | web_search calls | web_fetch calls | site_traverse calls |
|---|---|---|---|
| Simple lookup | 1-2 | 2-3 | 0 |
| Standard research | 3-4 | 4-6 | 0-1 |
| Complex multi-topic | 5 | 6-8 | 1-2 |

For hybrid tasks (internal + web), allocate roughly 60% of tool budget to whichever pipeline is primary and 40% to the secondary pipeline.

## When Web Search Is NOT Appropriate
- Entity-specific data (client returns, workpapers, filed documents) → use internal MCP RAG
- Information already available in internal document store → use internal MCP RAG
- Highly specific dollar amounts from client filings → use internal MCP RAG
- Web search is for LAW and GUIDANCE, not for client-specific data

## Guardrails
- Always complete the full pipeline: search → fetch → validate → synthesize
- Never skip Phase 4 (cross-validation) — always check for conflicts and recency
- If web search yields nothing useful after 3 searches, stop and report the gap
- Do not mix web-sourced regulatory information with internal client data without clear labeling
