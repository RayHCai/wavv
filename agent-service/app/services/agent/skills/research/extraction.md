# Research / Chunk Extraction
> **TLDR:** After chunk retrieval, check whether the returned chunks already answer the question. Record all extracted values in the scratch pad, then produce the final output.

## Core Principle: Minimum Sufficient Work

**Produce the final output as soon as you have enough information.** Only escalate to file reads or document downloads when the available information is insufficient. The materialized summary and inline chunk content are first-class sources — if they answer the question, record the values and produce the output.

## Mandatory: Record Before Output

**Every numeric value, entity name, and date that will appear in `output_text` MUST be recorded in scratch pad `extracted_values` BEFORE producing the final output.** This applies to all tasks regardless of complexity. The scratch pad write is lightweight and ensures source traceability.

## Decision Flow

After receiving a chunk retrieval response, follow this sequence. **Stop as soon as you reach a sufficient state.**

### 1. Check the Materialized Summary

The retrieval tool returns an inline summary alongside the raw chunks. Read it first.

**If the summary directly answers the question** with the values, entities, and dates needed — and the task is informational (not a formal notice response or reconciliation requiring traced amounts) — record the extracted values in scratch pad `extracted_values` with their chunk IDs, then **produce your final output.** Do not read the raw file. Do not call python3.

### 2. Check the Top Chunks Inline

If the summary is incomplete but the highest-scored chunk(s) contain your answer in clear, unambiguous context:

- Extract the relevant values (entity, amount, date, conclusion)
- Record them in scratch pad `extracted_values` with chunk IDs
- Cite them using the `[N]` markers shown in chunk headers
- **Produce your final output.**

### 3. Escalate Only When Needed

Use additional tools **only** when one of these gaps exists:

| Gap | Action |
|---|---|
| Summary and top chunks don't contain the target value | Read the materialized file with `python3` to scan lower-ranked chunks |
| Multiple values need to be cross-referenced across chunks | Write to `scratch_pad` to track them, then synthesize |
| Task requires **dollar amounts in a formal response** (notice response, reconciliation, assessment) | Download the source document for authoritative verification |
| Extracted value is **low confidence** — truncated, OCR artifacts, ambiguous entity/period | Download the source document |
| Values from **different chunks conflict** | Download to resolve which is current |
| Target data is **tabular** (schedules, worksheets, multi-column data) | Download and parse with `excel_inspect` / `excel_read_range` |
| Task requires **calculation tracing** (formula from inputs to result) | Download workbook and trace programmatically |
| **No chunks returned** for a value you know should exist | Use document ID from metadata to download directly |

### 4. Download Procedure (When Triggered)

1. **Resolve chunk to parent document**: Use chunk metadata `document_id` or look up via chunk ID
2. **Get download URL**: Use the document download tool for the parent document ID
3. **Download**: `download_file` with the pre-signed URL
4. **Parse**: Use the appropriate tool based on file type:
   - Excel/CSV → `excel_inspect` + `excel_read_range`
   - PDF → `python3` with pymupdf or text extraction
   - Other → `python3` with appropriate parser

## Chunk Array Structure

A retrieval response contains an array of chunk objects:

```
{
  "text": "...",           # Passage text (200-800 tokens typical, may be truncated)
  "id": "<hex>",           # Chunk ID — resolves to parent document via chunk lookup tool
  "score": 0.0-1.0,       # Semantic similarity score (higher = more relevant)
  "metadata": {            # When present:
    "document_id": "...",  #   Parent document identifier
    "document_name": "...",#   Human-readable document name
    "page": N,             #   Source page number
    "entity": "...",       #   Associated entity name
    "period": "..."        #   Tax period / date range
  }
}
```

Not all metadata fields are guaranteed. The `text` field is always present. Each chunk's content is prepended with a `[N]` citation marker header by the harness.

## Confidence Assessment

When you do extract values from chunks, classify them:

- **High confidence** — Clear value in unambiguous context (e.g., "Total franchise tax due: $45,230" mid-paragraph with surrounding context intact)
- **Low confidence** — Value present but context degraded: truncated at chunk boundary, OCR artifacts, table formatting lost, or could refer to a different entity/period
- **Fragment** — Chunk references the value type but the actual number is missing or cut off

High-confidence values from informational queries can go to output after recording in scratch pad `extracted_values`. Low-confidence values and fragments warrant escalation (see the gap table above).

## Guardrails

- Never treat a dollar amount from chunk text as authoritative for **formal responses** (notice responses, reconciliations, assessments) — download and verify programmatically
- Always cite values using the pre-assigned `[N]` markers from chunk headers
- If chunks produce conflicting values, do not pick one — flag the conflict and escalate to download
- Never assert a value was "not filed" or "does not exist" based on retrieval failure alone — state: "The value was not located using [N] query variations"
