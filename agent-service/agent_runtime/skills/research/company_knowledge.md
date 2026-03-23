# Company Knowledge Gathering

> **TLDR:** Search the client's internal document store via MCP RAG conversations to find workpapers, tax returns, schedules, and supporting documents. Use when you need client-specific data that lives in the document management system.

## When to Activate

- You need to find a specific workpaper, tax return, or schedule for a client entity
- A tax notice references documents that must be located and verified
- You need to confirm a filed amount by checking the original return
- Context documents don't contain the specific data point you need

## Approach

### Step 1 — Construct a Dimension-Based Query

Build your search query using the four tax document coordinates:

```
"{entity_name}" "{jurisdiction}" "{tax_year}" "{document_type}"
```

**Good queries:**
- `"Acme Corp" "Connecticut" "2022" workpaper`
- `"Acme Corp" CT-1120 2022`
- `"Acme Corp" "Form 1120" "December 2022"`

**Bad queries (too broad):**
- `find the workpaper for the state tax return that was filed for the entity in question`
- `all documents related to state income tax compliance`

### Step 2 — Interpret the RAG Response

RAG responses contain citations with `[ID: <chunk_id>]`. These are **automatically resolved** — the full source text is appended to the tool result under "Resolved source document chunks". Use this content directly for grounded analysis. No manual chunk retrieval calls needed.

### Step 3 — Graduated Retry on Partial Results

| Attempt | Query Strategy |
|---------|---------------|
| 1st | Primary dimension-based query |
| 2nd (if `[RAG_PARTIAL]`) | Reformulate — swap abbreviation/full name, change document type term |
| 3rd (if still `[RAG_PARTIAL]`) | Broaden — drop one dimension (e.g. remove jurisdiction) |
| After 3 failures | Record gap via `update_evidence` → `add_gap` |

**Important:** If the first search returns `[RAG_NOT_FOUND]`, stop immediately. The data is not in the system. Do NOT create additional conversations.

### Step 4 — Download and Verify

When a search returns document IDs referencing specific cells, sheets, or schedules:

1. Download the original file using `download_file`
2. Inspect it programmatically with `extract_excel_data` or `python3`
3. Do NOT rely on chunk content alone for any numerical assertion

### Step 5 — Record Evidence

After finding and verifying a value, immediately record it:

```
update_evidence → add_entry:
  field_path: "analysis.challenged_amount"
  value: 45678.90
  source: "workpaper_doc_id:Sheet1!D15"
  confidence: "high"

update_evidence → add_document_ref:
  document_id: "workpaper_doc_id"
```

## Budget Constraints

- Max 5 `create_conversation` calls per plan step
- Max 10 `create_conversation` calls per full attempt
- Max 15 total MCP calls per step (all types combined)

Use these budgets wisely. Precise queries on the first attempt save budget for downstream work.

## Tools Required

- `mcp_client` — RAG conversation search, document listing
- `download_file` — fetch files referenced in search results
- `python3` / `extract_excel_data` — programmatic verification of downloaded files

## Guardrails

- Never assert a value based solely on RAG chunk content when the original file can be downloaded and inspected programmatically
- Never create duplicate or near-duplicate queries (Jaccard similarity ≥ 0.7 triggers dedup)
- Always record search failures as gaps — do not silently skip missing data
- Respect conversation budgets — do not create unnecessary MCP conversations
