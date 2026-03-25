# Quality Assurance Skills

> **TLDR:** Self-validation methodology for verifying output correctness before final submission. Activate when the task produces dollar amounts, citations, tables, or structured data that must be verified against source material.

## When to Activate

- Task produces dollar amounts that must trace to source cell references
- Task cites IRC sections, regulations, or statutory references
- Task generates tables with numeric data that should cross-foot
- Output includes structured data that must satisfy internal consistency checks
- Plan includes a validation, QA, or cross-check phase
- Task is high-stakes (notice response, compliance workpaper, client deliverable)

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Output Validation | `output_validation.md` | Running domain-specific checks on the agent's own output before submission |

## Core Principle

The agent is its own first line of quality defense. Every factual assertion in the output should be checkable against evidence gathered during execution. Self-validation catches errors that are cheap to fix before submission but expensive to correct after. This is NOT a substitute for human review — it is a pre-filter that ensures the output meets minimum quality standards before reaching the reviewer.
