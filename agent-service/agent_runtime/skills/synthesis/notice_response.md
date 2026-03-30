# Tax Notice Response

> **TLDR:** Draft a formal response letter to a tax notice issued by the IRS or a state tax authority. Synthesize analysis findings, calculation trails, and statutory references into a professional, authoritative correspondence document.

## When to Activate

- The task is to respond to a tax notice (CP2000, Notice of Deficiency, state equivalent)
- Analysis of the notice has been completed and findings are available in the evidence ledger
- Calculation trail components have been identified and recorded
- The plan includes a drafting or synthesis step for the response letter

## Approach

### Step 1 — Gather All Evidence

Before drafting, review the full evidence ledger:

- **Resolved values**: High-confidence entries that should appear verbatim in the response
- **Unresolved gaps**: Missing data that must be disclosed, not papered over
- **Document references**: All source documents that support the response
- **Calculation trail**: The component breakdown proving the challenged amount

### Step 1.5 — Classify Response Type

Before drafting, determine what kind of response this evidence supports:

**Substantive response** — Use when:
- The evidence ledger contains specific dollar amounts relevant to the challenged items
- Downloaded workpapers or returns provide calculation trails
- RAG responses returned entity-specific financial data (even partial)
- You can trace at least one challenged amount to a source document

A substantive response includes actual numbers, calculation breakdowns, and direct rebuttals with evidence citations. This is ALWAYS preferred when data is available.

**Procedural response** — Use ONLY when:
- No financial data for the challenged items was found after exhaustive search (3+ query variations per item)
- All chunk ID resolution attempts failed to produce parseable documents
- The evidence ledger has no dollar-amount entries relevant to the challenged items

A procedural response uses "we will provide" language and requests additional time to gather documentation.

**Decision rule**: If the evidence ledger contains ANY dollar amounts or calculation components relevant to the challenged items — even partial data — draft a SUBSTANTIVE response. Fill gaps with `[DRAFT — REQUIRES REVIEW]` markers rather than defaulting to procedural. A response that says "the return shows $X on Line Y" with some gaps marked for review is far more valuable than one that says "we will provide this information at a later date."

#### Substantive Response Sub-Classification

After classifying as SUBSTANTIVE, determine the **response complexity**:

**Simple explanation** — Use when ALL of these are true:
- The authority is asking what a number is or how it was derived (e.g., "explain the $X deduction on Line Y")
- The answer is a straightforward component breakdown (A + B = C) or a reference to existing schedules/workpapers
- The taxpayer's position is not being contested — the authority just needs documentation or clarification
- No penalties are at issue

A simple explanation response is **one page or less**. It identifies the components, cites the supporting schedule already on file, and closes. No Statement of Facts, no Legal Basis, no entity background narrative. Think: "The $290M consists of Section 78 Gross-up ($56M) + Section 250 Deduction ($234M). See the Federal Schedule C you already have on file."

**Contested position** — Use when ANY of these are true:
- The authority proposes an adjustment the taxpayer disagrees with
- A legal interpretation or statutory argument is needed
- Penalties are being assessed and must be contested
- The taxpayer's reporting position needs affirmative defense

A contested position response uses the full letter structure from Step 2 below.

Record your classification decision in the scratch pad: `"Response type: SUBSTANTIVE/SIMPLE — authority requesting breakdown of [item], answer is component decomposition"` or `"Response type: SUBSTANTIVE/CONTESTED — authority proposing adjustment to [item], legal argument required"` or `"Response type: PROCEDURAL — no financial data found after [N] search attempts"`.

**Proportionality principle**: Match the length and complexity of the response to the complexity of the issue. A question that can be answered in three sentences should be answered in three sentences with a citation, not wrapped in five pages of legal framing. Over-documentation of simple items wastes reviewer time and obscures the answer.

### Step 2 — Structure the Response Letter

Choose the structure that matches your Step 1.5 sub-classification.

#### Structure A — Simple Explanation (for SUBSTANTIVE/SIMPLE)

```
1. Header
   - Date
   - Authority name and address
   - Re: Notice number, tax year, entity name, EIN/SSN

2. Brief Opening (1–2 sentences)
   - Acknowledge receipt, identify the item in question

3. Component Breakdown (the core of the response)
   - State the total amount
   - List each component with its dollar amount and IRC section (if applicable)
   - Cite the specific schedule, form, or workpaper where each component appears
   - Example: "The $290,929,708 reported on Line X consists of:
     (a) Section 78 Gross-up: $56,467,018
     (b) Section 250 Deduction: $234,462,690
     These amounts are reflected on the Federal Schedule C filed with the return."

4. Closing (1–2 sentences)
   - Offer to provide additional documentation if needed
   - Contact information
```

Target length: **under 2,000 characters** (~half a page). Do NOT add Statement of Facts, Legal Basis, entity background, or Combined Group explanations. The authority asked a question — answer it directly.

#### Structure B — Contested Position (for SUBSTANTIVE/CONTESTED)

```
1. Header
   - Date
   - Authority name and address
   - Re: Notice number, tax year, entity name, EIN/SSN

2. Opening
   - Acknowledge receipt of the notice
   - State the purpose (agreement, disagreement, partial agreement)
   - Reference the specific assessment or proposed adjustment

3. Statement of Facts
   - Entity background relevant to the issue
   - Timeline of relevant events
   - Description of the reported position

4. Analysis / Argument
   - For each challenged item:
     a. State the authority's position
     b. State the taxpayer's position with supporting evidence
     c. Cite applicable IRC sections / regulations (only if from research tools)
     d. Reference specific workpaper cells and calculation trail
   - Address penalties if applicable

5. Conclusion
   - Summarize the requested resolution
   - State the desired outcome (abatement, adjustment, etc.)

6. Attachments / Enclosures
   - List all supporting documents referenced
```

### Step 3 — Draft with Evidence Grounding

For every factual assertion in the letter:
1. Check that it traces to an evidence ledger entry
2. Include the source reference (document ID, cell reference)
3. If no evidence exists, mark as `[DRAFT — REQUIRES REVIEW]`

For dollar amounts:
- Use the exact values from the calculation trail
- Show the component breakdown when relevant
- If the trail doesn't match, disclose the discrepancy

### Step 4 — Handle Uncertainty

| Situation | Action |
|-----------|--------|
| Missing supporting document | List in `missing_documents`, mark section as `[DRAFT]` |
| Unverified calculation | Note in `attorney_review_notes`, set `requires_human_review: true` |
| Statutory question unresolved | Set `requires_attorney_review: true`, explain in notes |
| Low confidence on position | Set `confidence_score` accordingly, flag for review |

### Step 5 — Produce Final Output

Assemble the complete JSON output with all required fields:
- `response_letter`: The full text of the drafted letter
- `analysis`: Structured breakdown of the notice
- `calculation_trail`: Cell-level proof of the challenged amount
- `supporting_documents`: All referenced document IDs
- `confidence_score`: Overall confidence (0–1)
- Review flags and notes as appropriate

## Writing Style

- **Tone**: Precise, authoritative, professionally formal
- **Voice**: Third person for the entity ("The taxpayer"), first person plural for the firm ("We respectfully disagree")
- **Citations**: Only include statutory references returned by research tools
- **Numbers**: Always include exact dollar amounts with two decimal places
- **Dates**: Always use specific dates, never "recently" or "currently"
- **Brevity**: For simple explanations, every sentence must earn its place. If a sentence doesn't add information the authority needs to resolve the inquiry, cut it. Do not pad with background the authority already knows (they sent the notice — they know what it says)

## Tools Required

- `update_evidence` — read accumulated evidence for synthesis
- `python3` — any final calculations or formatting

## Guardrails

- Never include a statutory citation that wasn't returned by an MCP research tool in this session
- Never fabricate or estimate dollar amounts — use only values from the evidence ledger
- Always produce a response letter even when confidence is low — mark uncertain sections
- Ensure every `attorney_review_notes` entry maps to a specific issue, not generic disclaimers
- The response letter text should be self-contained — a human reviewer should understand the full argument without reading the JSON metadata
