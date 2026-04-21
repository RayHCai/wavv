# Research / Web Synthesis
> **TLDR:** Synthesize information from web sources into cited, credibility-weighted answers with explicit conflict surfacing.

## When to Activate
- After web search has retrieved content from multiple sources
- Task requires combining findings from web research into a coherent answer
- Output needs citations to external sources

## Citation Format
Every factual claim sourced from the web MUST include a citation:

```
The bonus depreciation rate under IRC §168(k) was reduced to 60% for property
placed in service during calendar year 2025 [1].

Sources:
[1] IRS — Rev. Proc. 2024-XX (irs.gov, accessed 2026-04-10)
[2] PwC Tax Insights — Bonus Depreciation Phase-Down (pwc.com, accessed 2026-04-10)
```

Format: `[N] Source Name — Document Title (domain, accessed YYYY-MM-DD)`

## Credibility-Weighted Synthesis
When multiple sources discuss the same topic, weight them by credibility tier:

1. **Lead with primary authority** (Tier 5): Statutes, regulations, IRS guidance — these are the definitive answer
2. **Supplement with professional analysis** (Tier 3): Big 4/law firm publications explain implications, exceptions, planning considerations
3. **Cross-reference secondary sources** (Tier 2): Tax publications provide additional context but should not override primary authority
4. **Flag unregistered sources** (Tier 1): Note when a claim comes only from an unregistered source

If only Tier 2-3 sources are available (no primary authority found), state this explicitly:
> "Based on professional analysis from [source], [finding]. Note: primary authority (statute/regulation text) was not located in this search."

## Conflict Handling
When sources disagree, do NOT silently choose one. Present the conflict explicitly:

| Conflict type | Handling |
|---|---|
| Federal vs. state | Present both with jurisdiction labels |
| Current vs. outdated | Lead with current, note prior rule with effective dates |
| Entity-type differences | Flag when rule varies by entity type (C-corp vs. S-corp vs. partnership) |
| Proposed vs. enacted | Label temporal status clearly ("proposed" vs. "enacted effective [date]") |
| Genuine conflict | Present both positions with source tiers and dates |

Example:
> "The IRS guidance [1] states X, while PwC's analysis [2] interprets this as Y. The discrepancy may be due to [reason]. The IRS guidance is the controlling authority."

## Confidence Markers
Include a confidence assessment based on source quality:

- **High confidence**: 2+ Tier 5 sources agree, published within 12 months
- **Medium confidence**: 1 Tier 5 source + corroborating Tier 3 analysis, or 2+ Tier 3 sources agree
- **Low confidence**: Only Tier 2-3 sources, or sources are >2 years old, or sources conflict
- **Insufficient evidence**: No relevant sources found above relevance threshold

## Combining Internal + External Findings
When the task involves both internal documents and web research:
1. Present internal findings first (entity-specific data)
2. Present web research findings second (regulatory context)
3. Connect them: "Based on the filed return [internal], the entity claimed X. Under current IRC §Y [web], this treatment is [correct/questionable/subject to the following rules]..."
4. Clearly label which findings are from internal vs. external sources

## Guardrails
- Never cite a source you did not actually fetch and read
- Never invent citation numbers — only cite sources that appear in your web research
- If a key fact has no source, mark it as `[source needed]` rather than fabricating a citation
- Record all cited sources in scratch pad for traceability
