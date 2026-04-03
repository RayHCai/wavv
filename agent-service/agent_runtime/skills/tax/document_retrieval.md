# Tax Document Retrieval

> **TLDR:** Locate tax workpapers, returns, and schedules by exploiting naming conventions, decomposing searches into multiple query variations, and following a graduated fallback ladder when specific documents can't be found.

## When to Activate

- You need to find a specific tax workpaper, return, or schedule
- A tax notice references a document or amount that must be traced to source
- You need to locate a filed return to verify a reported figure
- A specific schedule, form, or line item must be found in the document store

## Tax Document Naming Conventions

Tax workpapers and returns follow predictable naming patterns. Understanding these conventions lets you construct targeted search queries:

### Number Prefix System

Workpapers are typically numbered by category:
- **100-series**: Income and revenue schedules
- **200-series**: Deduction and expense schedules
- **300-series**: Tax computation and liability schedules
- **400-series**: Payment and credit schedules
- **500-series**: State-specific modifications and apportionment

### Entity Abbreviation Patterns

Entities appear in documents using multiple name forms:
- **Full legal name**: The complete registered name
- **Common abbreviation**: Shortened name or "Corp"/"Inc" suffix
- **Filing abbreviation**: Internal acronym or ticker-style short code
- **DBA or trade name**: May differ from legal entity name

Always try at least TWO name forms when searching for entity-specific documents.

### Jurisdiction Naming

Jurisdictions appear as:
- **Full name**: The full state name
- **Abbreviation**: Two-letter postal code
- **Form-specific**: State-prefixed form numbers (e.g., state abbreviation + form number)

### Common Document Types

| Document Type | Common Names in Store |
|--------------|----------------------|
| Filed return | Federal or state form number, "state return", "federal return" |
| Workpaper | "workpaper", "WP", "compliance workpaper", "tax workpaper" |
| Schedule | Schedule name/number, abbreviated schedule reference, "apportionment schedule" |
| Supporting doc | Informational returns, "supporting schedule" |

## Search Decomposition Strategy

Never rely on a single query. Decompose every document search into multiple targeted variations:

### Variation 1 — Entity + Document Type
```
"[Entity Name]" workpaper [year]
```

### Variation 2 — Form Number + Jurisdiction
```
[state form number] [year] "[Entity]"
```

### Variation 3 — Jurisdiction + Year + Entity Abbreviation
```
"[State]" "[year]" "[Entity Abbreviation]" return
```

### Variation 4 — Dollar Amount (when tracing a specific figure)
```
"[amount]" OR "[amount without commas]" "[Entity]" [year]
```

### Variation 5 — Schedule or Line Reference
```
"[Schedule Name]" "[Entity]" "[year]" OR "[topic keyword]" "[Entity]" "[State]"
```

Each query targets a different access dimension. If one dimension fails, another may succeed because the document was filed or indexed under a different naming convention.

## Fallback Ladder

When the specific document cannot be found, follow this graduated fallback:

| Priority | Target | Rationale |
|----------|--------|-----------|
| 1st | Specific schedule or workpaper (e.g. "[schedule name] workpaper") | Most granular — exact data needed |
| 2nd | Filed state return (e.g. "[state form] filed return") | Contains the reported figures that match the notice |
| 3rd | Federal return (e.g. "federal return") | State returns often reference or conform to federal schedules |
| 4th | Any document referencing the disputed amount | Cast a wide net using the dollar amount itself |
| 5th | Entity-level document listing | Discover what documents exist for this entity at all |

At each rung, try at least 2 query variations before descending to the next rung.

## Core Principle

RAG chat is for **discovery** — finding which documents exist and where. Once a RAG response references a document by name or ID, immediately pivot to direct access (`mcp_get_document` → `download_file` → `python3`). Do not ask the RAG to read, summarize, or extract data from a document it already identified. The RAG returns excerpts within a token budget and cannot guarantee complete tables, full schedules, or every line item in a breakdown.

## Approach

### Step 1 — Identify Document Coordinates

Before searching, extract the four dimensions from the task context:
1. **Entity name** (and generate 2-3 abbreviation variants)
2. **Jurisdiction** (full name AND abbreviation)
3. **Tax year / period** (calendar year, fiscal year end, or period dates)
4. **Document type** (what specific schedule, return, or workpaper is needed)

Record these coordinates in the scratch pad before starting searches.

### Step 2 — Execute Decomposed Searches

Run queries in order of specificity (most specific first):
1. All four coordinates combined
2. Drop document type, search by entity + jurisdiction + year
3. Swap entity name form (abbreviation ↔ full name)
4. Search by form number + entity
5. If tracing an amount, search by dollar value + entity

### Step 3 — Evaluate and Pivot

After each RAG query, check the response for document references and act accordingly:

- **Response names or IDs a document** → **Stop searching. Pivot immediately.** Call `mcp_get_document` → `download_file` → `python3` to access the document directly. Do NOT fire another RAG query asking for details from a document the RAG already found — the RAG returned what it could within its token budget. The source file has everything.
- **Response references a related but not target document** → Note it as a fallback source, continue with the next query variation.
- **Response is empty or irrelevant** → Immediately try the next variation. Do NOT retry the same query with minor rephrasing — the retrieval ceiling is the same regardless of wording.

**Anti-pattern to avoid:** Firing 2–3 RAG queries that all ask "what is the breakdown of $X" or "what are the specific line items in [schedule]" with slightly different phrasing. If the first query found the document but returned truncated data, the second and third will hit the same truncation. Download the file instead.

### Step 4 — Descend the Fallback Ladder

If all specific queries fail, descend to the next rung:
- Broaden from specific schedule → full return
- Broaden from state return → federal return
- Broaden from federal return → any document with the disputed amount

### Step 5 — Record Outcome

After search completion:
- **Found**: `update_evidence` → `add_entry` with exact source reference
- **Found via fallback**: `update_evidence` → `add_entry` with source + note that the specific schedule was not found but the value was confirmed via the return
- **Not found after full ladder**: `update_evidence` → `add_gap` with all queries tried, severity "high"

## Budget Constraints

- Max 5 `create_conversation` calls per fallback rung
- Max 15 total `create_conversation` calls across the full search
- **Max 1 RAG query per document once identified** — after any RAG response that names a document ID, your next action for that document must be direct access, not another RAG query
- Do NOT exceed these limits — if a document cannot be found within budget, record the gap and proceed

## Tools Required

- `mcp_create_conversation` — RAG search for document discovery
- `mcp_get_document_ocr_download_url` — direct access when document ID is known
- `download_file` — retrieve discovered files
- `python3` / `extract_excel_data` — programmatic verification

## Guardrails

- Never assert a value was "not filed" or "does not exist" based on search failure alone. The document may exist under a different name or index entry. State: "The document was not located in the document store using [N] query variations."
- Always try at least 2 entity name forms before concluding a search is exhausted
- Never skip the fallback ladder — if the specific schedule isn't found, the filed return may contain the same data
- Record every query attempted in the evidence ledger gap entry so the evaluator can verify search exhaustion
