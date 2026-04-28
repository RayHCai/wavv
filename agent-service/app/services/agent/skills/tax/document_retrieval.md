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

Try additional name forms only if the initial query returns no relevant results.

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

## Tax-Specific Query Templates

Before searching, extract four document coordinates from the task context:
1. **Entity name** (and generate 2-3 abbreviation variants)
2. **Jurisdiction** (full name AND abbreviation)
3. **Tax year / period** (calendar year, fiscal year end, or period dates)
4. **Document type** (what specific schedule, return, or workpaper is needed)

Record these coordinates in the scratch pad before starting searches. Then use these tax-specific query patterns:

### Variation 1 — Entity + Document Type
`"[Entity Name]" workpaper [year]`

### Variation 2 — Form Number + Jurisdiction
`[state form number] [year] "[Entity]"`

### Variation 3 — Jurisdiction + Year + Entity Abbreviation
`"[State]" "[year]" "[Entity Abbreviation]" return`

### Variation 4 — Dollar Amount (when tracing a specific figure)
`"[amount]" OR "[amount without commas]" "[Entity]" [year]`

### Variation 5 — Schedule or Line Reference
`"[Schedule Name]" "[Entity]" "[year]" OR "[topic keyword]" "[Entity]" "[State]"`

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

At each rung, try query variations until you find the document or further attempts are unlikely to help, then descend to the next rung.

## Core Principle

Chunk retrieval is for **discovery** — finding which documents exist and where. Once a retrieval response references a document by name or ID, run the extraction pass (`research/extraction`) and pivot to direct access when triggered. Do not fire additional retrieval queries to read data from a document you've already identified.

**Anti-pattern to avoid:** Firing 2–3 retrieval queries that all ask "what is the breakdown of $X" or "what are the specific line items in [schedule]" with slightly different phrasing. If the first query found the document but returned truncated chunk data, download the file instead.

## Scope Pivot: Question vs Answer Documents

Tax data frequently spans multiple document types. The document containing the *question* (e.g., a state notice referencing a disputed deduction) is rarely the same as the document containing the *answer* (e.g., a compliance workpaper with the deduction breakdown).

After each retrieval round, explicitly classify what you found:
- **Found the question document** — you can see the line item or total but not its components → pivot to workpapers, supporting schedules, or federal returns
- **Found the answer document** — you have the breakdown or source data → extract and stop
- **Found neither** — broaden: try a different entity name form, remove jurisdiction filter, or search by dollar amount

Common source-answer document pairs:
| Question document | Answer likely in |
|-------------------|-----------------|
| State return (form line item) | State compliance workpapers, federal return |
| Federal return (schedule total) | Supporting workpapers, subsidiary schedules |
| Tax notice (disputed amount) | Filed return showing the reported figure |
| Apportionment schedule (factor) | Entity-level revenue/payroll/property detail |

## Guardrails

- Never assert a value was "not filed" or "does not exist" based on search failure alone. State: "The document was not located in the document store using [N] query variations."
- Try additional entity name forms before concluding a search is exhausted, but only if prior queries returned no relevant results
- Never skip the fallback ladder — if the specific schedule isn't found, the filed return may contain the same data
- Record every query attempted in the scratch pad `open_questions` section so the evaluator can verify search exhaustion
