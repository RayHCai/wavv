# Research / Chunk Extraction
> **TLDR:** After chunk retrieval, systematically extract structured data from the returned chunk array before deciding whether to download source documents. This skill defines how to scan chunks, what to extract, when extraction is sufficient, and when to escalate to direct file access.

## When to Activate

- Immediately after any RAG search response that returns chunk content
- When processing chunks from a prior retrieval step that haven't been extracted yet
- Before making any decision about whether to download source documents

## Chunk Array Structure

A retrieval response contains an array of chunk objects. Each chunk provides:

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

Not all metadata fields are guaranteed. The `text` field is always present. Citations appear inline as `[ID: <hex>]`.

## Extraction Pass

Run this pass on EVERY chunk array response. Do not skip it, even if the chunks don't appear to contain your target information — incidental data is common and valuable.

### Step 1: Scan for Value Types

Scan each chunk's text for these categories, in order:

| Category | What to capture | Record in scratch pad section |
|---|---|---|
| **Dollar amounts** | Any numeric value with currency context ($, USD, "amount", "total") | `extracted_values` with chunk ID attribution |
| **Entity names** | Taxpayer names, agency names, counterparty names | `extracted_values` |
| **Form/schedule references** | "[Schedule X], Line [N]", "[Form XXXX], page [N]" | `extracted_values` |
| **Date references** | Filing dates, tax years, effective dates, deadline dates | `extracted_values` |
| **Document references** | Document names, filing IDs, workpaper names mentioned in chunk text | `extracted_values` as `available_docs: name (ID: xxx)` |
| **Chunk IDs** | All `[ID: <hex>]` citations in the response | `extracted_values` for later resolution |
| **Statutory citations** | IRC sections, Treasury Reg numbers, state code references | `extracted_values` with verbatim quote |

Record findings immediately via `scratch_pad` → `append_section`. Do not batch — extract as you scan.

### Step 2: Assess Extraction Quality

After scanning, classify each extracted value:

- **High confidence** — The chunk contains the value in clear, unambiguous context (e.g., "Total franchise tax due: $45,230" appearing mid-paragraph with surrounding context intact)
- **Low confidence** — The value appears but context is degraded: truncated at chunk boundary, OCR artifacts present, table formatting lost, or the value could refer to a different entity/period
- **Fragment** — The chunk references the value type but the actual number is missing or cut off (e.g., "the total on Line 7 was..." with no number following)

### Step 3: Route Based on Extraction Results

This is where the "use RAG to find, use direct tools to read" principle becomes concrete:

#### Extraction Sufficient — No Download Needed

All of these must be true:
- The target value(s) are extracted at **high confidence**
- The values appear in **2+ chunks** that agree (cross-chunk corroboration)
- The task does NOT involve dollar amounts that will be cited in a formal response
- No chunk boundaries cut through the relevant data

When sufficient: record the values, attribute them to chunk IDs, and proceed to synthesis. Skip download.

#### Download Required — Escalate to Direct Access

Trigger download if ANY of these conditions apply:

| Trigger | Why | Action |
|---|---|---|
| Task involves **dollar amounts in a formal response** (notice response, reconciliation, assessment) | Chunk text is approximate — OCR and chunking introduce errors in numbers | Resolve chunk ID → parent document → download → parse programmatically |
| Extracted value is **low confidence** or **fragment** | Chunk context is insufficient to trust the value | Download the source document for authoritative read |
| Values from **different chunks conflict** | Chunks may come from different document versions or periods | Download to resolve which is current |
| Target data is **tabular** (schedules, worksheets, multi-column data) | Table structure is destroyed by chunking | Download and use `excel_inspect` / `excel_read_range` or `python3` |
| Chunk text shows **OCR artifacts** (garbled characters, missing digits, merged words) | OCR quality is too low to trust extracted values | Download original file |
| Task requires **calculation tracing** (following a formula from inputs to result) | Individual cells/line items can't be reliably extracted from prose chunks | Download workbook and trace programmatically |
| **No chunks returned** for a value you know should exist | The document exists but the index didn't surface the right passage | Use document ID from metadata or prior discovery to download directly |

#### Download Procedure

When download is triggered:
1. **Resolve chunk to parent document**: Use the chunk ID from extraction to look up the parent document ID (via chunk metadata or a follow-up retrieval query)
2. **Get download URL**: Use the document download tool to get a pre-signed URL for the parent document ID
3. **Download**: `download_file` with the pre-signed URL
4. **Parse**: Use appropriate tool based on file type:
   - Excel/CSV → `excel_inspect` + `excel_read_range`
   - PDF → `python3` with pymupdf or text extraction
   - Other → `python3` with appropriate parser

## Short-Circuit Rules

These rules skip the full extraction pass when the answer is immediately obvious:

1. **Exact match on first chunk**: The highest-scored chunk contains your target value in unambiguous context, and the task is informational (not a formal response requiring traced amounts). → Extract, record, move on.

2. **Document discovery complete**: You were searching for which document contains a value (not the value itself). The chunk metadata gives you the document ID and name. → Record the document reference, skip to download if you need the actual data.

3. **Negative result confirmed**: The top 3 chunks are all high-relevance-scored but none contain anything related to your query topic. The retrieval is confidently empty. → Record the gap, do not retry with the same query.

4. **Statute text retrieved verbatim**: An external-search chunk contains the full statutory text you need (IRC section, regulation). The text is self-contained (not cut off). → Extract the citation and text, no download needed for statutory provisions.

## Budget Awareness

Extraction itself is free (no API calls — it's local processing of already-retrieved chunks). Downloads are expensive. Before triggering a download:

- Check if you've already downloaded this document in a prior step (check scratch pad `extracted_values` for `available_docs`)
- Check if another chunk from the same document might contain the missing data (query the scratch pad before re-retrieving)
- Prefer one download of the full document over multiple chunk resolutions from the same source

## Guardrails

- Never skip the extraction pass — even "irrelevant" chunks contain incidental data
- Never treat a dollar amount from chunk text as authoritative for formal responses
- Never conflate chunk metadata (which may be sparse or missing) with extracted content (which comes from the text itself)
- Always attribute extracted values to their chunk IDs — this is your traceability chain
- If extraction produces conflicting values from different chunks, do NOT average or pick one — flag the conflict and escalate to download
