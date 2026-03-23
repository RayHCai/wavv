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

### Step 2 — Structure the Response Letter

A tax notice response follows this standard structure:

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

## Tools Required

- `update_evidence` — read accumulated evidence for synthesis
- `python3` — any final calculations or formatting

## Guardrails

- Never include a statutory citation that wasn't returned by an MCP research tool in this session
- Never fabricate or estimate dollar amounts — use only values from the evidence ledger
- Always produce a response letter even when confidence is low — mark uncertain sections
- Ensure every `attorney_review_notes` entry maps to a specific issue, not generic disclaimers
- The response letter text should be self-contained — a human reviewer should understand the full argument without reading the JSON metadata
