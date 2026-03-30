# General Excel Manipulation

> **TLDR:** Standard patterns for reading, extracting, filtering, and transforming Excel data. Use as a reference for any Excel operation that doesn't fall under tracing or table understanding.

## When to Activate

- Task requires reading specific cell ranges or entire sheets
- Task requires filtering rows by criteria (non-zero values, specific labels)
- Task requires comparing values across sheets or workbooks
- Task requires extracting data for use in downstream analysis or output

## Approach

### One-Shot Extraction Pipeline

For most extraction tasks, use the full pipeline — it handles sheet discovery, header matching, and column extraction in one call:

```python
from excel_toolkit import extract_excel_data

result = extract_excel_data(
    path="/tmp/workpaper.xlsx",
    target_sheet="State Detail",         # or None for all sheets
    target_identifier="<target_jurisdiction>",  # fuzzy-matches column headers
    header_threshold=0.5,
    label_column="A",
    start_row=2,
)
# Returns:
# {
#   "sheets_found": ["Summary", "State Detail"],
#   "extractions": [{
#     "sheet": "State Detail",
#     "column_letter": "D",
#     "header_text": "<matched_header>",
#     "similarity": 0.85,
#     "data": [{"row": 5, "label": "Additions", "value": 12345, "cell_ref": "D5"}, ...],
#     "numeric_count": 15
#   }],
#   "has_numeric_data": true,
#   "error": null
# }
```

### Reading Specific Ranges

When you know exactly what you need:

```python
from excel_toolkit import cell_range

# Read a specific block
data = cell_range(path, "Sheet1", "B2:F20")

# Read formulas instead of values
formulas = cell_range(path, "Sheet1", "B2:F20", data_only=False)
```

### Filtering Extracted Data

After extraction, filter in Python:

```python
from excel_toolkit import extract_labeled_column

items = extract_labeled_column(path, sheet, "D")

# Non-zero numeric items only
numeric_items = [
    item for item in items
    if isinstance(item["value"], (int, float)) and item["value"] != 0
]

# Items matching a label pattern
import re
additions = [
    item for item in items
    if re.search(r"addition|add-back", item["label"], re.IGNORECASE)
]
```

### Cross-Sheet Comparison

When verifying that a summary sheet matches detail sheets:

```python
from excel_toolkit import cell_range, trace_formula

# Read summary value
summary_val = cell_range(path, "Summary", "D15")[0][0]

# Trace its formula to find the source
trace = trace_formula(path, "Summary", "D15")
# trace["formula"] might be "='State Detail'!D45"
# trace["precedents"] shows the source cells

# Read the source value directly
detail_val = cell_range(path, "State Detail", "D45")[0][0]

# Compare
assert abs(summary_val - detail_val) < 0.01, f"Mismatch: {summary_val} vs {detail_val}"
```

### Batch Processing Multiple Files

When handling multiple downloaded workbooks:

```python
from excel_toolkit import sheet_names, extract_excel_data

results = {}
for file_path in downloaded_files:
    sheets = sheet_names(file_path)
    extraction = extract_excel_data(file_path, target_identifier=target)
    results[file_path] = extraction
```

## Tools Required

- `python3` — execute excel_toolkit functions and custom analysis scripts
- `file_excel` — direct cell/range reads (simpler, no python3 overhead)
- `extract_excel_data` — tool-call version of the extraction pipeline
- `download_file` — fetch Excel files from document store before inspection

## Guardrails

- Always use `data_only=True` (default) when you need evaluated values; use `data_only=False` only when inspecting formula strings
- Cap `max_rows` appropriately — default 500 is generous; for large workbooks, narrow the range
- When comparing floating-point dollar amounts, use tolerance (`abs(a - b) < 0.01`), not exact equality
- Never modify source Excel files — all operations are read-only
- Record every extracted value in the evidence ledger immediately after reading
