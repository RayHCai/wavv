# External MCP Search

> **TLDR:** Use MCP chat with external search enabled to look up tax law, IRC sections, Treasury Regulations, state statutes, and other authoritative tax references not found in the client's document store. Use when internal documents don't contain the regulatory or statutory knowledge needed.

## When to Activate

- You need to cite a specific IRC section, Treasury Regulation, or Revenue Procedure
- A state's conformity or decoupling from federal provisions needs to be determined
- The notice references a statutory provision that must be analyzed
- Internal document search has no relevant results for a legal/regulatory question

## Approach

### Step 1 — Determine If External Search Is Needed

External search is for **regulatory and statutory knowledge**, not client data. Use it when:
- You need to know what IRC § 199A requires
- You need to determine if a state conforms to federal bonus depreciation
- You need the text of a specific Treasury Regulation
- A notice cites a code section you need to interpret

Do NOT use external search for:
- Finding client workpapers or tax returns (use company knowledge search instead)
- Looking up filed amounts or entity-specific data

### Step 2 — Construct the Research Query

Frame queries as specific legal questions:

**Good queries:**
- `IRC section 199A qualified business income deduction requirements`
- `Connecticut conformity to federal bonus depreciation IRC 168(k) 2022`
- `Treasury Regulation 1.199A-1 safe harbor requirements`
- `New York State Tax Law section 208 combined reporting`

**Bad queries:**
- `tax deduction rules` (too vague)
- `what does the IRS say about this` (no specificity)

### Step 3 — Use the MCP Chat Tool with External Search

Check the MCP tool listing for the chat tool's external-search input parameter and set it accordingly. The exact parameter name varies by MCP server configuration.

### Step 4 — Validate and Cite

When external search returns statutory references:
1. Confirm the IRC section / regulation number is correctly cited
2. Verify the provision applies to the relevant tax year (statutes change)
3. Record the citation in your analysis with the specific section number

### Step 5 — Record Evidence

```
update_evidence → add_entry:
  field_path: "analysis.key_issues"
  value: "IRC § 199A requires..."
  source: "external_search:IRC_199A"
  confidence: "high"
```

## Tools Required

- `mcp_client` — MCP chat with external search capability

## Guardrails

- Only cite IRC sections, Treasury Regulations, Revenue Procedures, or state-equivalent statutes that are explicitly returned by a research tool in this session
- If tax research has not been performed, do not include any statutory citations
- Do NOT answer tax law questions from general knowledge alone — always ground answers in retrieved results
- Cross-check that cited provisions are effective for the relevant tax year — tax law changes between years
