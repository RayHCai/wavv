# Tax Document Skills

> **TLDR:** Domain knowledge for locating and retrieving tax workpapers, returns, schedules, and supporting documents. Activate when the task involves tax compliance, tax notice responses, or any work requiring specific tax filings.

## When to Activate

- Task references tax workpapers, returns, schedules, or compliance documents
- Task involves a tax notice (CP2000, Notice of Deficiency, state assessment)
- Task requires locating filed returns, amended returns, or supporting schedules
- Task mentions entity names with jurisdiction-specific filings
- Input context contains references to tax years, form numbers, or filing jurisdictions

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Document Retrieval | `document_retrieval.md` | Searching for and locating tax workpapers, returns, and schedules |

## Core Principle

Tax documents follow predictable naming and organizational conventions. Exploiting these conventions through multi-strategy search decomposition dramatically improves retrieval success compared to single broad queries.
