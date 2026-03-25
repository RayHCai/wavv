# General Tax Correspondence

> **TLDR:** Templates and methodology for common tax communications — POA cover letters, extension requests, estimated payment voucher memos, engagement letters, and transmittal letters. Each document type has required elements and formatting conventions.

## When to Activate

- Task requires any formal tax communication other than a notice response
- Task mentions POA, power of attorney, extension, estimated payment, engagement, or representation
- Task involves producing a cover letter, transmittal, or filing memo

## Document Types

### Power of Attorney Cover Letter

Accompanies Form 2848 (federal) or state POA form submission.

**Required elements:**
1. **Header block**: Firm name, address, phone, date
2. **Addressee**: Correct IRS or state authority address for POA processing
3. **Re: line**: Taxpayer name, EIN/SSN, tax form(s), tax period(s)
4. **Body**: Purpose statement, representative information (name, CAF number, PTIN), authorized acts, tax matters and periods
5. **Enclosures**: Form 2848 (or state equivalent), any supporting documents
6. **Signature block**: Representative name, title, firm

**Template:**
```
[Firm Letterhead]

[Date]

[Authority Name]
[Authority Address]

Re: Power of Attorney — [Taxpayer Name], EIN [XX-XXXXXXX]
    Tax Form(s): [Form 1120 / CT-1120 / etc.]
    Tax Period(s): [Year(s)]

Dear Sir or Madam:

Enclosed please find Form 2848, Power of Attorney and Declaration of
Representative, authorizing [Representative Name] (CAF No. [XXXXXX],
PTIN [PXXXXXXXX]) of [Firm Name] to represent [Taxpayer Name] before
the Internal Revenue Service regarding the above-referenced tax matters.

The representative is authorized to [receive and inspect confidential
tax information / perform all acts on behalf of the taxpayer / etc.]
for the tax periods indicated.

Please do not hesitate to contact our office at [phone] should you
require additional information.

Respectfully,

[Representative Name]
[Title]
[Firm Name]

Enclosures: Form 2848
```

### Extension Request

Cover letter for automatic extension filings (Form 7004 federal, state equivalents).

**Required elements:**
1. **Entity identification**: Name, EIN, fiscal year end
2. **Tax form**: The return being extended (Form 1120, 1065, etc.)
3. **Tax year/period**: The specific period
4. **Estimated tax liability**: Best estimate of total tax
5. **Amount paid**: Payments already made (estimated, withholding)
6. **Balance due**: Amount remitted with extension (`=estimated_liability - amount_paid`)
7. **Extension type**: Automatic (Form 7004) vs discretionary

**State-specific notes:**
- Some states auto-extend with the federal extension (e.g., CT, NY) — no separate filing needed
- Other states require a separate extension form (e.g., CA Form 7004-A equivalent)
- Always verify via MCP research or `jurisdiction/state_reference` whether a separate state extension is required

### Estimated Payment Voucher Memo

Accompanies estimated tax payment submissions.

**Required elements:**
1. **Entity identification**: Name, EIN
2. **Payment period**: Quarter (Q1-Q4) and tax year
3. **Payment amount**: Dollar amount with computation basis
4. **Computation basis**: How the estimated amount was determined
   - Prior year safe harbor (100% or 110% of prior year tax)
   - Annualized income method
   - Adjusted seasonal installment method
5. **Payment method**: Check, EFT, EFTPS reference number

**Template pattern:**
```
Re: [Entity Name], EIN [XX-XXXXXXX]
    Estimated Tax Payment — [Q1/Q2/Q3/Q4] [Year]

Payment Amount: $[XX,XXX.XX]

Computation:
  Prior year tax liability:         $[XX,XXX.XX]
  Safe harbor percentage:           [100%/110%]
  Annual estimated tax:             $[XX,XXX.XX]
  Quarterly installment (÷ 4):     $[XX,XXX.XX]
  Less: prior quarterly payments:  ($[XX,XXX.XX])
  Amount due this quarter:          $[XX,XXX.XX]
```

### Engagement Letter

Defines scope of professional services for a tax engagement.

**Required elements:**
1. **Parties**: Firm name and client entity name
2. **Scope of services**: Specific returns to be prepared, advisory scope, periods covered
3. **Fee arrangement**: Fixed fee, hourly, or hybrid; billing frequency
4. **Client responsibilities**: Providing complete and accurate information, timely responses
5. **Limitations**: What is NOT included (e.g., audit representation, state filings unless specified)
6. **Confidentiality**: Data handling and privacy provisions
7. **Termination**: How either party can end the engagement

**Note:** Engagement letter content is highly firm-specific. Draft with standard provisions and set `requires_human_review: true` — the supervising professional must customize before sending.

### Transmittal Letter

Generic cover letter for document submissions.

**Required elements:**
1. **Addressee**: Correct authority or recipient
2. **Re: line**: Entity, reference number, purpose
3. **Document list**: Numbered list of all enclosed documents with page counts
4. **Purpose statement**: Why the documents are being submitted
5. **Contact information**: For questions or follow-up

## Approach

### Step 1 — Identify Document Type and Requirements

1. Determine which template applies from the task description
2. Extract key identifiers: entity name, EIN/SSN, jurisdiction, tax period
3. Identify any jurisdiction-specific requirements (call `lookup_skill` for `jurisdiction/state_reference` if needed)

### Step 2 — Gather Required Data

1. Check the evidence ledger for entity details, tax amounts, filing references
2. List all required elements for the identified document type
3. For any missing required data, check the task input context
4. Record what is available and what is missing in the scratch pad

### Step 3 — Draft Using Template

1. Follow the template pattern for the identified document type
2. Fill all placeholders from evidence and task context
3. For dollar amounts, use exact values from evidence — never estimate
4. For dates, use specific format: "Month DD, YYYY" (e.g., "March 15, 2026")

### Step 4 — Validate Required Elements

Run a checklist for the document type:

| Element | Present? | Source |
|---------|----------|--------|
| Entity name | | |
| EIN/SSN | | |
| Tax period | | |
| Jurisdiction | | |
| [Type-specific items] | | |

Mark any missing required element as `[DRAFT — REQUIRES REVIEW]` in the letter text.

### Step 5 — Produce Output

Assemble the final output JSON:
```json
{
  "correspondence": {
    "document_type": "poa_cover_letter | extension_request | ...",
    "letter_text": "Full text of the letter",
    "entity_name": "...",
    "jurisdiction": "...",
    "tax_period": "...",
    "enclosures": ["Form 2848", "..."]
  },
  "confidence_score": 0.0,
  "requires_human_review": true,
  "missing_elements": ["..."]
}
```

## Writing Style

- **Tone**: Formal, professional, concise — no colloquialisms or contractions
- **Addressee**: Use the correct official name (e.g., "Internal Revenue Service Center" not "IRS"; "Department of Revenue Services" not "CT DRS")
- **References**: Include all reference numbers (notice number, EIN, tax year, form number) in the Re: line
- **Dates**: Always specific, formatted as "Month DD, YYYY"
- **Amounts**: Dollar sign, commas, two decimal places ($1,234,567.89)
- **Closing**: "Respectfully," or "Very truly yours," — standard professional closings

## Tools Required

- `update_evidence` — read accumulated evidence for letter content
- `scratch_pad` — track required elements checklist and draft notes
- `python3` — date calculations (extension deadlines, quarterly payment due dates)
- `mcp_client` — look up entity details, filing references, or jurisdiction-specific requirements if needed

## Guardrails

- Every letter MUST include entity name, EIN/SSN, tax year, and jurisdiction (where applicable)
- Never fabricate reference numbers, CAF numbers, PTINs, or EINs — use only values from evidence or task context
- Required legal language (e.g., POA authorization scope) must match the jurisdiction's requirements — verify via research if unsure
- Mark any section where required information is missing as `[DRAFT — REQUIRES REVIEW]`
- Set `requires_human_review: true` if ANY required element is missing or any legal language is uncertain
- Engagement letters should ALWAYS have `requires_human_review: true` — they require firm-specific customization
- Never send or submit correspondence autonomously — the output is always a draft for human review
