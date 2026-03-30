# Number Tracing

> **TLDR:** Trace a dollar amount from a tax notice back through workpaper formulas to its source cells, building a verifiable calculation trail. Use when the task requires proving where a number comes from.

## When to Activate

- A tax notice challenges a specific dollar amount
- You need to verify how a reported figure was calculated
- A line item is labeled "Other", "Total adjustments", or any aggregated label
- The plan includes steps to build `calculation_trail` output

## Approach

### Step 1 — Locate the Workpaper

Use the MCP search tool to find the compliance workpaper for the relevant entity, jurisdiction, form type, and tax year. Use short, dimension-based queries:

- `"{entity_name}" "{state}" "{tax_year}" workpaper`
- If the result is insufficient: try ONE reformulation (e.g. swap abbreviation for full state name)
- If the information is clearly not available or two failures: flag in `missing_documents`, set `requires_human_review: true`

Download the file with `download_file` once found.

### Step 2 — Identify the Target Column

Use `fuzzy_match_header()` to find the column for the jurisdiction in question. Workpapers typically use a column-per-state layout with state abbreviations or full names in the header.

```python
from excel_toolkit import fuzzy_match_header
matches = fuzzy_match_header(path, sheet, "<target_jurisdiction>", threshold=0.5)
# Returns: [{"column_letter": "D", "header_text": "<match>", "similarity": 0.85, "header_row": 1}]
```

Record the column letter and sheet name for subsequent steps.

### Step 3 — Extract All Line Items

Use `extract_labeled_column()` to read every row with a label and a non-zero value in the target column.

```python
from excel_toolkit import extract_labeled_column
items = extract_labeled_column(path, sheet, "D", label_column="A", start_row=2)
# Returns: [{"row": 5, "label": "State additions", "value": 12345, "cell_ref": "D5"}, ...]
```

### Step 4 — Subset-Sum Match

Use `subset_sum_match()` to find which line items compose the challenged amount:

```python
from excel_toolkit import subset_sum_match
result = subset_sum_match(items, target=challenged_amount, tolerance=1.0)
```

- If `matched: true` — proceed to record the components
- If `matched: false` — report the closest match, flag the discrepancy in `attorney_review_notes`

### Step 5 — Record Cell References

For each component in the matching subset, record evidence:

```python
# Use update_evidence tool for each component
add_entry(
    field_path="calculation_trail.component_values",
    value={"cell": "D15", "value": 12345, "label": "State additions"},
    source="workpaper.xlsx!Sheet1!D15"
)
```

Map into `calculation_trail`:
- `source_document_id`: the workpaper document ID
- `sheet`: the sheet name
- `formula`: human-readable description (e.g. "Sum of state additions per workpaper column D")
- `component_values`: list of `{cell, value, label}` tuples

### Step 6 — Cross-Validate Against the Return

For every component, use MCP search to find the corresponding entry on the filed tax return. Confirm values match. If a component cannot be validated, note it as unverified in `attorney_review_notes`.

## Tools Required

- `mcp_client` — document search and retrieval
- `download_file` — fetch workpaper files
- `python3` — run excel_toolkit functions
- `extract_excel_data` — one-shot extraction pipeline
- `file_excel` — direct cell/range reads

## Guardrails

- Never assert a cell value without reading it programmatically — do not rely on RAG chunk content alone for numerical assertions
- Always record evidence via `update_evidence` immediately after extracting a value
- If subset-sum matching fails, report the discrepancy rather than inventing an explanation
- Cap formula tracing to 3 levels of precedent depth to avoid infinite recursion on circular references
