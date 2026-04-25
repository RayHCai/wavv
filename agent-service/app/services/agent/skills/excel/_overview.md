# Excel Skills

> **TLDR:** Inspect, navigate, extract, generate, and reconcile data in Excel workbooks. Compose extraction strategies from primitive tools — discover the workbook structure first, then read targeted ranges.

## When to Activate

- Task references Excel files (.xlsx, .xls), workbooks, or spreadsheets
- Task requires reading, extracting, or analyzing tabular data
- Task requires creating a new workbook, schedule, or report
- Task requires verifying or tracing amounts back to source cells
- Task requires reconciling figures across documents
- Task requires inserting or constructing formulas
- Context documents include downloaded Excel files

## Available Sub-Skills

| Sub-Skill | File | Use When |
|-----------|------|----------|
| Excel Operations | `excel.md` | Reading, writing, navigating, and reconciling Excel workbooks — includes tool reference, formula authoring, number tracing, and cross-document reconciliation |

## Core Principle

**Discover first, extract second.** Always call `excel_inspect` to map the workbook structure before reading specific ranges. Do not assume where data lives. All derived values must be Excel formulas, not hard-coded numbers. Compose extraction strategies from primitive tools rather than relying on a single pipeline.
