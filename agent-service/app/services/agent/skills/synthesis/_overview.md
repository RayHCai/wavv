# Synthesis Skills

> **TLDR:** Capabilities for assembling analysis findings into structured deliverables — response letters, formal correspondence, and complete output documents. Activate when the task transitions from data gathering to output production.

## When to Activate

- Analysis and research phases are complete and findings need to be assembled
- Task requires drafting a formal response letter to a tax authority
- Task requires producing a structured JSON output from accumulated evidence
- Plan steps are labeled as "drafting", "synthesis", or "response generation"

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Notice Response | `notice_response.md` | Drafting a formal response to a tax notice from IRS or state authority |

## Core Principles

### Evidence-First Synthesis

The scratch pad `extracted_values` section is the PRIMARY source for output synthesis. Step summaries are secondary. Every value in the output must trace back to a recorded scratch pad entry.

### Grounded Citations Only

Only cite statutory references (IRC sections, Treasury Regulations) that were explicitly returned by a research tool during execution. Never cite from general knowledge.

### Complete Output Over Perfect Output

A draft with gaps clearly marked is always better than no output. Use `[DRAFT — REQUIRES REVIEW]` markers for uncertain sections rather than omitting them.
