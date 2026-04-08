"""LLM-based metadata extraction for processed documents.

Calls Claude Haiku on the first ~2000 tokens of a document's processed text
to extract structured metadata (doc_type, tax_year, entity_name, etc.).
Runs after Docling processing but before chunking/embedding.
"""

import json
import re
from dataclasses import asdict, dataclass, field

import structlog
import tiktoken

from app.core.config import settings
from app.services.business_logic.entity_normalization import normalize_entity_name
from app.services.business_logic.haiku_helpers import call_haiku, parse_json_response
from app.services.business_logic.jurisdiction_utils import US_STATE_ABBREVS, US_STATES
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

# Minimum remaining tokens to bother with partial text
MIN_PARTIAL_TOKENS = 50

# Standard EIN length (digits only, before formatting as XX-XXXXXXX)
EIN_DIGIT_COUNT = 9

# ---------------------------------------------------------------------------
# EIN validation
# ---------------------------------------------------------------------------

# IRS-assigned EIN prefixes.  Prefixes not in this set are invalid or
# reserved and indicate either an OCR error or a non-US identifier.
_VALID_EIN_PREFIXES: frozenset[str] = frozenset(
    [f'{i:02d}' for i in range(1, 7)]  # 01-06
    + [f'{i:02d}' for i in range(10, 17)]  # 10-16
    + [f'{i:02d}' for i in range(20, 28)]  # 20-27
    + [f'{i:02d}' for i in range(30, 40)]  # 30-39
    + [f'{i:02d}' for i in range(40, 49)]  # 40-48
    + [f'{i:02d}' for i in range(50, 69)]  # 50-68
    + [f'{i:02d}' for i in range(71, 78)]  # 71-77
    + [f'{i:02d}' for i in range(80, 89)]  # 80-88
    + [f'{i:02d}' for i in range(90, 100)]  # 90-99
)

# Common OCR character confusions in numeric fields
_OCR_DIGIT_CORRECTIONS: dict[str, str] = {
    'O': '0',
    'o': '0',
    'l': '1',
    'I': '1',
    'S': '5',
    'B': '8',
    'Z': '2',
    'G': '6',
}


def validate_and_repair_ein(raw: str) -> str:
    """Validate an EIN and attempt to repair common OCR errors.

    Applies character-level OCR corrections (O→0, l→1, etc.), strips
    non-digit characters, validates the 2-digit prefix against the
    IRS-assigned range, and returns the formatted XX-XXXXXXX string.

    Args:
        raw: Raw EIN string, possibly with OCR errors or formatting.

    Returns:
        Formatted EIN (XX-XXXXXXX) if valid, empty string otherwise.
    """
    if not raw or not raw.strip():
        return ''

    # Apply OCR corrections character by character
    corrected = ''.join(_OCR_DIGIT_CORRECTIONS.get(c, c) for c in raw)
    digits = re.sub(r'\D', '', corrected)

    if len(digits) != EIN_DIGIT_COUNT:
        return ''

    prefix = digits[:2]
    if prefix not in _VALID_EIN_PREFIXES:
        logger.debug('invalid_ein_prefix', raw=raw, prefix=prefix)
        return ''

    return f'{digits[:2]}-{digits[2:]}'


# Valid special jurisdiction values (not a US state name or abbreviation)
_VALID_SPECIAL_JURISDICTIONS = {'federal', 'multi-state'}


def _normalize_jurisdiction(raw: str) -> str:
    """Normalize a jurisdiction string without rejecting unrecognized values.

    - Maps 2-letter abbreviations to full state names (e.g., 'CT' → 'Connecticut')
    - Title-cases known state names
    - Preserves special values ('federal', 'multi-state')
    - Stores unrecognized values as-is (with a debug log) instead of rejecting them
    """
    if not raw or not raw.strip():
        return ''
    cleaned = raw.strip()
    lower = cleaned.lower()
    if lower in _VALID_SPECIAL_JURISDICTIONS:
        return cleaned
    # Known full state names → title-case
    if lower in US_STATES:
        return lower.title()
    # 2-letter abbreviation → expand to full name
    upper = cleaned.upper()
    if upper in US_STATE_ABBREVS:
        from app.services.business_logic.jurisdiction_utils import ABBREV_TO_FULL

        return ABBREV_TO_FULL.get(upper, upper)
    # Unrecognized — store raw value, don't reject
    logger.debug('unrecognized_jurisdiction_stored', raw_value=raw)
    return cleaned


def _validate_jurisdiction(raw: str) -> str:
    """Return the jurisdiction if it's a valid US state or special value, else ''.

    Legacy whitelist-based validator. Used when ENABLE_FREE_TEXT_JURISDICTION is False.
    """
    if not raw:
        return ''
    lower = raw.strip().lower()
    if lower in _VALID_SPECIAL_JURISDICTIONS:
        return raw.strip()
    if lower in US_STATES:
        return lower.title()
    upper = raw.strip().upper()
    if upper in US_STATE_ABBREVS:
        return upper
    logger.warning('invalid_jurisdiction_rejected', raw_value=raw)
    return ''


@dataclass
class EntityReference:
    """A single entity reference extracted from a document."""

    name: str = ''
    alias_type: str = ''  # 'PERSON' or 'COMPANY'
    reference_type: str = ''  # 'full_name', 'abbreviation', 'filer_code', 'ein'
    confidence: float = 1.0  # 0.0-1.0; lowered for truncated/suspect OCR names


@dataclass
class DocumentMetadata:
    """Structured metadata extracted from a document."""

    doc_type: str = ''
    doc_description: str = ''
    entity_name: str = ''
    entity_id: str = ''
    tax_year: int = 0
    jurisdiction: str = ''
    filing_period_start: str = ''
    filing_period_end: str = ''
    sheet_names: list[str] = field(default_factory=list)
    sheet_purpose: str = ''
    original_filename: str = ''
    document_number: str = ''
    filer_code: str = ''
    binder_code: str = ''
    entity_references: list[EntityReference] = field(default_factory=list)
    resolved_entity_id: str = ''
    retrieval_description: str = ''
    is_amended: bool = False
    document_category: str = (
        ''  # 'tax_return', 'tax_workpaper', 'correspondence', 'general'
    )

    def to_dict(self) -> dict:
        return asdict(self)


EXTRACTION_PROMPT_TEMPLATE = """\
You are a document metadata extraction assistant. Analyze the following document \
text and extract structured metadata.

Document filename: {filename}

Document text (first portion):
---
{text_sample}
---

Extract the following fields as JSON. If you cannot determine a field, use an \
empty string "" for text fields or 0 for numeric fields.

{{
  "doc_type": "The form number or document type (e.g., 'Form CT-1120CU', 'W-2', 'K-1', 'Invoice')",
  "doc_description": "A brief description of what this document is (e.g., 'Connecticut Combined Unitary Corporation Business Tax Return')",
  "entity_name": "The primary entity/company/individual name on the document",
  "entity_id": "The EIN, SSN, or other identifying number (e.g., '38-3233149')",
  "tax_year": 0,
  "jurisdiction": "The state or jurisdiction (e.g., 'Connecticut', 'Federal', 'New York')",
  "filing_period_start": "Filing period start date in YYYY-MM-DD format, or empty string",
  "filing_period_end": "Filing period end date in YYYY-MM-DD format, or empty string",
  "document_number": "An internal document tracking or reference number (e.g., '#200', 'Doc 12345'). NOT barcodes — ignore long alphanumeric codes like '1120CU1221V011062'. Empty string if not found.",
  "filer_code": "The short (2-4 letter) entity abbreviation or filer code found in headers, footers, cover pages, or watermarks (e.g., 'SLS', 'PAR', 'LPC'). This is a preparer/filer identifier, not a form number or jurisdiction code. Empty string if not found.",
  "binder_code": "The workpaper or engagement binder identifier (e.g., 'C0002161', 'CUMI'). This is NOT a tax registration number, EIN, SSN, CT-reg number, or state ID — those belong in entity_id. A binder code groups related workpapers together. Empty string if not found.",
  "is_amended": false,
  "document_category": "One of: 'tax_return' (filed tax forms like 1040, 1120, CT-1120CU), 'tax_workpaper' (supporting schedules, depreciation, apportionment), 'correspondence' (emails, letters, memos, notices), 'general' (anything else — contracts, invoices, reports)",
  "retrieval_description": "Write 1-3 sentences describing this document for search retrieval. Include: what the document is (form type, purpose), which filing groups or filer codes it covers (use short codes like SLS, PAR — not full legal names), jurisdictions and tax years, and what information someone would find in it. Use domain-specific terms that bridge how users search and how data is stored (e.g., form numbers, workpaper references, filer codes). Do NOT include the entity's full legal name — focus on terms that differentiate this document from others in the same engagement.",
  "entity_references": [
    {{
      "name": "The entity name, abbreviation, filer code, or EIN exactly as it appears",
      "alias_type": "PERSON or COMPANY",
      "reference_type": "One of: full_name, abbreviation, filer_code, ein"
    }}
  ]
}}

Extract ALL entity references found in the document — include the primary entity, \
any secondary entities, abbreviated names, filer codes, and EINs. Each gets its own \
entry in entity_references. For alias_type, use PERSON for individuals (names on W-2s, \
K-1s, personal returns) and COMPANY for businesses, LLCs, corporations, trusts, etc.

IMPORTANT — Do NOT include these as entity references:
- Government agencies, tax authorities, and regulatory bodies (e.g., IRS, \
Department of Revenue, Franchise Tax Board, FTB, CTCAC, California Tax Credit \
Allocation Committee, EDD, Board of Equalization, CDTFA, Maine Revenue Service, \
Comptroller of Public Accounts, Secretary of State, HUD, Social Security \
Administration, Department of the Treasury, State Tax Commission)
- Elected officials or form signatories (e.g., Gavin Newsom, Glenn Hegar) — \
these appear on forms but are not entities associated with the filing
- Contact persons, tax preparers, authorized representatives, and non-taxpayer \
signatories (e.g., "Prepared by John Smith", "Contact: Jane Doe", "Authorized \
Signature: M. Johnson") — only extract a person as an entity if they are the \
actual taxpayer or filer named on the return, NOT someone who merely signed, \
prepared, or is listed as a contact on the document
- Form names or numbers (e.g., Form 4891, Form 4905, Schedule C) — these belong \
in doc_type, not entity_references
- Generic placeholders (e.g., PARENT, COMPANY A, Member A, Taxpayer ABC, \
Filer, Spouse)
- Entity classification types (e.g., C Corporation, C CORP, S Corporation, LLC, \
Partnership) — these describe business structure, not entity names
- Jurisdictions used as entity names (e.g., do not list "California" or \
"Connecticut" as a COMPANY — those are jurisdictions, not resolvable entities)

If text appears concatenated (e.g., "NatSmith WAVV LLC Northwest Registered \
Agent, LLC"), split it into separate entity references — one per real-world \
entity. Do not extract the concatenated string as a single reference.

If a name appears truncated due to OCR or page boundaries (e.g., "Corporati", \
"Smith & Asso", "First Nat"), prefer the longest and most complete version of \
that name found elsewhere in the document. Do NOT extract obviously incomplete \
fragments when no complete version is available — skip them entirely.

For is_amended: set true if this is an amended return (Form 1040-X, 1120-X, \
or if the document says "Amended", "Superseding", "As Corrected", or "Amended \
Return"). Set false for original filings.

Return ONLY the JSON object, no other text."""

EXCEL_EXTRACTION_PROMPT_TEMPLATE = """\
You are a document metadata extraction assistant. Analyze the following Excel \
workbook content and extract structured metadata.

Document filename: {filename}

Sheet names: {sheet_names}
{excel_context}
Content sample (first rows from each sheet):
---
{text_sample}
---

Extract the following fields as JSON. If you cannot determine a field, use an \
empty string "" for text fields or 0 for numeric fields.

Important:
- For multi-state workbooks (columns are US states), set jurisdiction to "multi-state".
- For entity_name, use the parent company name if identifiable, or list all \
entity/filer codes (e.g., "Perrigo (PAR/SLS/LPC)"). Do NOT use column headers \
like "Combined Filers" as entity names.
- Use detected entity/filer codes and state columns (listed above) to inform \
your extraction.

{{
  "doc_type": "The form number or document type (e.g., 'Depreciation Schedule', 'Apportionment Workpaper', 'Tax Return')",
  "doc_description": "A brief description of what this workbook contains",
  "entity_name": "The primary entity/company/individual name or entity codes",
  "entity_id": "The EIN, SSN, or other identifying number",
  "tax_year": 0,
  "jurisdiction": "The state or jurisdiction, or 'multi-state' for multi-state workbooks",
  "filing_period_start": "Filing period start date in YYYY-MM-DD format, or empty string",
  "filing_period_end": "Filing period end date in YYYY-MM-DD format, or empty string",
  "sheet_names": [],
  "sheet_purpose": "Overall purpose of this workbook (e.g., 'depreciation schedule', 'apportionment workpaper')",
  "document_number": "An internal document tracking or reference number (e.g., '#200', 'Doc 12345'). NOT barcodes — ignore long alphanumeric codes like '1120CU1221V011062'. Empty string if not found.",
  "filer_code": "The short (2-4 letter) entity abbreviation(s) or filer code(s) (e.g., 'SLS', 'PAR', 'LPC'). This is a preparer/filer identifier, not a form number or jurisdiction code. For workbooks with multiple filers, list all separated by comma. Empty string if not found.",
  "binder_code": "The workpaper or engagement binder identifier(s) (e.g., 'C0002161', 'CUMI'). This is NOT a tax registration number, EIN, SSN, CT-reg number, or state ID — those belong in entity_id. A binder code groups related workpapers together. For workbooks with multiple binders, list all separated by comma. Empty string if not found.",
  "is_amended": false,
  "document_category": "One of: 'tax_return' (filed tax forms like 1040, 1120, CT-1120CU), 'tax_workpaper' (supporting schedules, depreciation, apportionment), 'correspondence' (emails, letters, memos, notices), 'general' (anything else — contracts, invoices, reports)",
  "retrieval_description": "Write 1-3 sentences describing this workbook for search retrieval. Include: what the workbook is (type, purpose), which filing groups or filer codes it covers (use short codes like SLS, PAR — not full legal names), jurisdictions and tax years, and what information someone would find in it. Use domain-specific terms that bridge how users search and how data is stored (e.g., workpaper references, filer codes, sheet purposes). Do NOT include the entity's full legal name — focus on terms that differentiate this workbook from others in the same engagement.",
  "entity_references": [
    {{
      "name": "The entity name, abbreviation, filer code, or EIN exactly as it appears",
      "alias_type": "PERSON or COMPANY",
      "reference_type": "One of: full_name, abbreviation, filer_code, ein"
    }}
  ]
}}

Extract ALL entity references found in the workbook — include the primary entity, \
any secondary entities, abbreviated names, filer codes, and EINs. Each gets its own \
entry in entity_references. For alias_type, use PERSON for individuals and COMPANY \
for businesses, LLCs, corporations, trusts, etc.

IMPORTANT — Do NOT include these as entity references:
- Government agencies, tax authorities, and regulatory bodies (e.g., IRS, \
Department of Revenue, Franchise Tax Board, FTB, CTCAC, California Tax Credit \
Allocation Committee, EDD, Board of Equalization, CDTFA, Maine Revenue Service, \
Comptroller of Public Accounts, Secretary of State, HUD, Social Security \
Administration, Department of the Treasury, State Tax Commission)
- Elected officials or form signatories (e.g., Gavin Newsom, Glenn Hegar) — \
these appear on forms but are not entities associated with the filing
- Contact persons, tax preparers, authorized representatives, and non-taxpayer \
signatories (e.g., "Prepared by John Smith", "Contact: Jane Doe", "Authorized \
Signature: M. Johnson") — only extract a person as an entity if they are the \
actual taxpayer or filer named on the return, NOT someone who merely signed, \
prepared, or is listed as a contact on the document
- Form names or numbers (e.g., Form 4891, Form 4905, Schedule C) — these belong \
in doc_type, not entity_references
- Generic placeholders (e.g., PARENT, COMPANY A, Member A, Taxpayer ABC, \
Filer, Spouse)
- Entity classification types (e.g., C Corporation, C CORP, S Corporation, LLC, \
Partnership) — these describe business structure, not entity names
- Jurisdictions used as entity names (e.g., do not list "California" or \
"Connecticut" as a COMPANY — those are jurisdictions, not resolvable entities)

If text appears concatenated (e.g., "NatSmith WAVV LLC Northwest Registered \
Agent, LLC"), split it into separate entity references — one per real-world \
entity. Do not extract the concatenated string as a single reference.

If a name appears truncated due to OCR or page boundaries (e.g., "Corporati", \
"Smith & Asso", "First Nat"), prefer the longest and most complete version of \
that name found elsewhere in the document. Do NOT extract obviously incomplete \
fragments when no complete version is available — skip them entirely.

For is_amended: set true if this is an amended return (Form 1040-X, 1120-X, \
or if the document says "Amended", "Superseding", "As Corrected", or "Amended \
Return"). Set false for original filings.

Return ONLY the JSON object, no other text."""


def _truncate_to_tokens(text: str, max_tokens: int, encoding) -> str:
    """Truncate text to fit within max_tokens by splitting on words."""
    words = text.split()
    partial = []
    partial_tokens = 0
    for word in words:
        word_tokens = len(encoding.encode(word + ' '))
        if partial_tokens + word_tokens > max_tokens:
            break
        partial.append(word)
        partial_tokens += word_tokens
    return ' '.join(partial)


def _gather_text_sample(
    docling_json: dict,
    max_tokens: int = 2000,
    multi_position: bool = False,
) -> str:
    """Gather a text sample from a Docling JSON output.

    Args:
        docling_json: Docling JSON output
        max_tokens: Token budget for sampling
        multi_position: When True, sample from 3 positions (start, ~30%, end)
            to capture metadata spread across the document. When False, sample
            sequentially from the start (legacy behavior).
    """
    encoding = tiktoken.get_encoding('cl100k_base')

    if multi_position:
        return _gather_multi_position_sample(docling_json, max_tokens, encoding)

    text_parts: list[str] = []
    total_tokens = 0

    # Try texts array first
    texts = docling_json.get('texts', [])
    for text_item in texts:
        text = text_item.get('text', '')
        if not text.strip():
            continue
        tokens = len(encoding.encode(text))
        if total_tokens + tokens > max_tokens:
            remaining = max_tokens - total_tokens
            if remaining > MIN_PARTIAL_TOKENS:
                partial = _truncate_to_tokens(text, remaining, encoding)
                if partial:
                    text_parts.append(partial)
            break
        text_parts.append(text)
        total_tokens += tokens

    # Fallback to main_text if texts array was empty
    if not text_parts:
        main_text = docling_json.get('main_text', '')
        if main_text:
            tokens = len(encoding.encode(main_text))
            if tokens > max_tokens:
                text_parts.append(_truncate_to_tokens(main_text, max_tokens, encoding))
            else:
                text_parts.append(main_text)

    raw = '\n\n'.join(text_parts)
    return strip_boilerplate(raw)


def _gather_multi_position_sample(
    docling_json: dict,
    max_tokens: int,
    encoding,
) -> str:
    """Sample text from 3 positions to capture metadata spread across the document.

    Positions:
    - Start: first 1500 tokens (cover page, headers, form identification)
    - Middle (~30%): 1000 tokens (first form body, entity details)
    - End: last 500 tokens (signatures, filing info, amended indicators)

    Falls back to sequential sampling if the document is too short to benefit.
    """
    texts = docling_json.get('texts', [])
    if not texts:
        main_text = docling_json.get('main_text', '')
        if not main_text:
            return ''
        return strip_boilerplate(_truncate_to_tokens(main_text, max_tokens, encoding))

    # Collect all non-empty text items with their token counts
    items: list[tuple[str, int]] = []
    cumulative_tokens = 0
    for text_item in texts:
        text = text_item.get('text', '')
        if not text.strip():
            continue
        tokens = len(encoding.encode(text))
        items.append((text, tokens))
        cumulative_tokens += tokens

    if not items:
        return ''

    # If total document fits within budget, just return all of it
    if cumulative_tokens <= max_tokens:
        raw = '\n\n'.join(t for t, _ in items)
        return strip_boilerplate(raw)

    # Budget allocation: start=1500, middle=1000, end=500 (total 3000 typical)
    # Scale proportionally if max_tokens is smaller
    start_budget = int(max_tokens * 0.50)
    mid_budget = int(max_tokens * 0.33)
    end_budget = max_tokens - start_budget - mid_budget

    # Sample from start
    start_parts: list[str] = []
    start_used = 0
    for text, tokens in items:
        if start_used + tokens > start_budget:
            remaining = start_budget - start_used
            if remaining > MIN_PARTIAL_TOKENS:
                partial = _truncate_to_tokens(text, remaining, encoding)
                if partial:
                    start_parts.append(partial)
            break
        start_parts.append(text)
        start_used += tokens

    # Find ~30% mark in token space
    target_mid_tokens = int(cumulative_tokens * 0.30)
    running = 0
    mid_start_idx = 0
    for i, (_, tokens) in enumerate(items):
        running += tokens
        if running >= target_mid_tokens:
            mid_start_idx = i
            break

    mid_parts: list[str] = []
    mid_used = 0
    for text, tokens in items[mid_start_idx:]:
        if mid_used + tokens > mid_budget:
            remaining = mid_budget - mid_used
            if remaining > MIN_PARTIAL_TOKENS:
                partial = _truncate_to_tokens(text, remaining, encoding)
                if partial:
                    mid_parts.append(partial)
            break
        mid_parts.append(text)
        mid_used += tokens

    # Sample from end (walk backwards)
    end_parts: list[str] = []
    end_used = 0
    for text, tokens in reversed(items):
        if end_used + tokens > end_budget:
            remaining = end_budget - end_used
            if remaining > MIN_PARTIAL_TOKENS:
                partial = _truncate_to_tokens(text, remaining, encoding)
                if partial:
                    end_parts.append(partial)
            break
        end_parts.append(text)
        end_used += tokens
    end_parts.reverse()

    # Join sections with separator
    sections = []
    if start_parts:
        sections.append('\n\n'.join(start_parts))
    if mid_parts:
        sections.append('\n\n'.join(mid_parts))
    if end_parts:
        sections.append('\n\n'.join(end_parts))

    raw = '\n---\n'.join(sections)
    return strip_boilerplate(raw)


def _detect_excel(docling_json: dict) -> bool:
    """Detect whether the Docling JSON represents an Excel document."""
    # Excel documents typically have sheet-level structure in metadata
    metadata = docling_json.get('metadata', {})
    if 'sheets' in metadata or 'sheet_names' in metadata:
        return True

    # Check if tables dominate the content (typical for Excel)
    tables = docling_json.get('tables', [])
    texts = docling_json.get('texts', [])
    return bool(tables and len(tables) > len(texts) * 2)


def _get_sheet_names(docling_json: dict) -> list[str]:
    """Extract sheet names from Excel Docling JSON."""
    metadata = docling_json.get('metadata', {})
    if 'sheet_names' in metadata:
        return metadata['sheet_names']
    if 'sheets' in metadata:
        return [s.get('name', f'Sheet{i}') for i, s in enumerate(metadata['sheets'])]
    return []


def _build_excel_context(docling_json: dict) -> str:
    """Build structured context from column identity data for the P0 prompt."""
    col_identities = docling_json.get('metadata', {}).get('column_identities', {})
    if not col_identities:
        return ''

    all_abbrs: set[str] = set()
    all_filers: set[str] = set()
    all_binders: set[str] = set()

    for sheet_idents in col_identities.values():
        for col_ident in sheet_idents.values():
            if col_ident.get('abbr'):
                all_abbrs.add(col_ident['abbr'])
            if col_ident.get('filer'):
                all_filers.add(col_ident['filer'])
            if col_ident.get('binder'):
                all_binders.add(col_ident['binder'])

    lines: list[str] = []
    if all_abbrs:
        lines.append(f'Detected state columns: {", ".join(sorted(all_abbrs))}')
    if all_filers:
        lines.append(f'Detected entity/filer codes: {", ".join(sorted(all_filers))}')
    if all_binders:
        lines.append(f'Detected binder codes: {", ".join(sorted(all_binders))}')

    return '\n'.join(lines)


def _build_extraction_prompt(
    text_sample: str,
    filename: str | None,
    is_excel: bool,
    sheet_names: list[str] | None = None,
    docling_json: dict | None = None,
) -> str:
    """Build the Haiku prompt for metadata extraction."""
    if is_excel:
        excel_context = ''
        if docling_json:
            excel_context = _build_excel_context(docling_json)
        if excel_context:
            excel_context = '\n' + excel_context + '\n'
        return EXCEL_EXTRACTION_PROMPT_TEMPLATE.format(
            filename=filename or 'unknown',
            sheet_names=', '.join(sheet_names or []),
            excel_context=excel_context,
            text_sample=text_sample,
        )
    return EXTRACTION_PROMPT_TEMPLATE.format(
        filename=filename or 'unknown',
        text_sample=text_sample,
    )


def _parse_metadata_response(response_text: str) -> DocumentMetadata:
    """Parse Haiku's JSON response into DocumentMetadata.

    Handles missing fields gracefully with sensible defaults.
    """
    try:
        data = parse_json_response(response_text)
    except (json.JSONDecodeError, ValueError):
        logger.warning('metadata_json_parse_failed', response=response_text[:200])
        return DocumentMetadata()

    if not isinstance(data, dict):
        logger.warning('metadata_json_not_dict', response=response_text[:200])
        return DocumentMetadata()

    # Handle tax_year as string or int
    tax_year = data.get('tax_year', 0)
    if isinstance(tax_year, str):
        try:
            tax_year = int(tax_year)
        except (ValueError, TypeError):
            tax_year = 0

    # Parse entity references
    entity_refs: list[EntityReference] = []
    for ref in data.get('entity_references', []) or []:
        if isinstance(ref, dict) and ref.get('name'):
            alias_type = str(ref.get('alias_type', 'COMPANY')).upper()
            if alias_type not in ('PERSON', 'COMPANY'):
                alias_type = 'COMPANY'
            ref_type = str(ref.get('reference_type', 'full_name'))
            if ref_type not in ('full_name', 'abbreviation', 'filer_code', 'ein'):
                ref_type = 'full_name'
            entity_refs.append(
                EntityReference(
                    name=str(ref['name']),
                    alias_type=alias_type,
                    reference_type=ref_type,
                )
            )

    # Normalize entity name for consistent storage/matching
    raw_entity_name = str(data.get('entity_name', ''))
    if settings.ENABLE_ENTITY_NAME_NORMALIZATION:
        entity_name = normalize_entity_name(raw_entity_name)
    else:
        entity_name = raw_entity_name

    # Validate and repair entity_id if it looks like an EIN
    raw_entity_id = str(data.get('entity_id', ''))
    entity_id = raw_entity_id
    if raw_entity_id and re.search(r'\d', raw_entity_id):
        validated = validate_and_repair_ein(raw_entity_id)
        if validated:
            entity_id = validated
        # If validation fails but it's not clearly an EIN pattern, keep the
        # original value (could be a non-EIN identifier like a state reg number)

    return DocumentMetadata(
        doc_type=str(data.get('doc_type', '')),
        doc_description=str(data.get('doc_description', '')),
        entity_name=entity_name,
        entity_id=entity_id,
        tax_year=tax_year,
        jurisdiction=(
            _normalize_jurisdiction(str(data.get('jurisdiction', '')))
            if settings.ENABLE_FREE_TEXT_JURISDICTION
            else _validate_jurisdiction(str(data.get('jurisdiction', '')))
        ),
        filing_period_start=str(data.get('filing_period_start', '')),
        filing_period_end=str(data.get('filing_period_end', '')),
        sheet_names=data.get('sheet_names', []) or [],
        sheet_purpose=str(data.get('sheet_purpose', '')),
        document_number=str(data.get('document_number', '')),
        filer_code=str(data.get('filer_code', '')),
        binder_code=str(data.get('binder_code', '')),
        entity_references=entity_refs,
        retrieval_description=str(data.get('retrieval_description', '')),
        is_amended=bool(data.get('is_amended', False)),
        document_category=str(data.get('document_category', '')),
    )


# Government agencies / tax authorities that should never be entity references.
# Checked via exact match (uppercased) and substring patterns.
_GOVERNMENT_AGENCY_EXACT: set[str] = {
    'IRS',
    'FTB',
    'CTCAC',
    'EDD',
    'BOE',
    'CDTFA',
    'SSA',
    'HUD',
    'SOS',
    'INTERNAL REVENUE SERVICE',
    'FRANCHISE TAX BOARD',
    'CALIFORNIA TAX CREDIT ALLOCATION COMMITTEE',
    'EMPLOYMENT DEVELOPMENT DEPARTMENT',
    'BOARD OF EQUALIZATION',
    'CALIFORNIA DEPARTMENT OF TAX AND FEE ADMINISTRATION',
    'MAINE REVENUE SERVICE',
    'COMPTROLLER OF PUBLIC ACCOUNTS',
    'SOCIAL SECURITY ADMINISTRATION',
    'SECRETARY OF STATE',
    'STATE TAX COMMISSION',
    'DEPARTMENT OF THE TREASURY',
    'TREASURY DEPARTMENT',
    'DEPARTMENT OF HOUSING AND URBAN DEVELOPMENT',
}

_GOVERNMENT_AGENCY_SUBSTRINGS: list[str] = [
    'DEPARTMENT OF REVENUE',
    'DEPARTMENT OF TAXATION',
    'TAX COMMISSION',
    'TAX BOARD',
    'REVENUE SERVICE',
    'COMPTROLLER',
    'BOARD OF EQUALIZATION',
]

# Catch-all regex for "[Agency Type] of X" patterns not in the exact/substring lists
_GOVERNMENT_AGENCY_PATTERN = re.compile(
    r'\b(?:Department|Bureau|Commission|Board|Office|Division|Authority|Agency)'
    r'\s+of\s+\w+',
    re.IGNORECASE,
)

_GOVERNMENT_KEYWORDS: set[str] = {
    'department',
    'bureau',
    'commission',
    'board',
    'office',
    'division',
    'authority',
    'agency',
    'administration',
    'service',
    'treasury',
    'comptroller',
    'revenue',
}


def _is_government_agency(name: str) -> bool:
    """Return True if the name matches a known government agency or tax authority."""
    upper = name.upper()

    # Primary: exact match (fast, no false positives)
    if upper in _GOVERNMENT_AGENCY_EXACT:
        return True

    # Secondary: substring patterns
    if any(sub in upper for sub in _GOVERNMENT_AGENCY_SUBSTRINGS):
        return True

    # Tertiary: regex for "Department/Bureau/etc. of X" pattern
    if _GOVERNMENT_AGENCY_PATTERN.search(name):
        return True

    # Quaternary: state name + government keyword combo
    name_lower = name.lower()
    name_words = set(name_lower.split())
    return bool(
        name_words & _GOVERNMENT_KEYWORDS
        and any(state in name_lower for state in US_STATES)
    )


def _detect_truncated_name(name: str, reference_type: str) -> bool:
    """Heuristic: return True if a name looks truncated by OCR or page boundaries.

    Signals checked:
    - full_name with fewer than 3 characters
    - Last word is a single letter (e.g., "Corporation O")
    - Name ends with common truncation patterns (trailing hyphen, ampersand, slash)
    - Contains control characters or non-printable chars (OCR corruption)
    """
    # EINs and filer_codes have their own validation; skip them
    if reference_type in ('ein', 'filer_code'):
        return False

    min_full_name_length = 3
    min_words_for_trailing_check = 2

    # Very short full names are suspect
    if reference_type == 'full_name' and len(name) < min_full_name_length:
        return True

    # Name ends with a lone single letter (e.g., "Smith A", "Corp L")
    words = name.split()
    if (
        len(words) >= min_words_for_trailing_check
        and len(words[-1]) == 1
        and words[-1].isalpha()
    ):
        return True

    # Trailing truncation characters
    if name.rstrip() and name.rstrip()[-1] in ('-', '&', '/', '\\', ','):
        return True

    # Control characters or non-printable chars suggest OCR corruption
    return bool(re.search(r'[\x00-\x1f\x7f-\x9f]', name))


def _normalize_entity_references(
    refs: list[EntityReference],
) -> list[EntityReference]:
    """Normalize and deduplicate entity references.

    - Strips leading/trailing whitespace, collapses internal multi-spaces
    - Normalizes EINs to XX-XXXXXXX format
    - Filters out government agencies that slipped through prompt instructions
    - Detects truncated / OCR-corrupted names and flags them as low confidence
    - Deduplicates by (uppercase name, reference_type) keeping first occurrence
    """
    seen: set[tuple[str, str]] = set()
    result: list[EntityReference] = []

    for ref in refs:
        # Strip control characters before whitespace normalization
        cleaned_name = re.sub(r'[\x00-\x1f\x7f-\x9f]', '', ref.name)
        cleaned_name = ' '.join(cleaned_name.split())
        if not cleaned_name:
            continue

        # Validate and normalize EINs to XX-XXXXXXX format
        if ref.reference_type == 'ein':
            validated_ein = validate_and_repair_ein(cleaned_name)
            if validated_ein:
                cleaned_name = validated_ein
            else:
                # Invalid EIN — skip this reference entirely
                logger.debug(
                    'entity_ref_skipped_invalid_ein',
                    raw_name=cleaned_name,
                )
                continue

        # Skip government agencies (safety net for prompt misses)
        if _is_government_agency(cleaned_name):
            logger.debug(
                'entity_ref_skipped_government_agency',
                name=cleaned_name,
            )
            continue

        dedup_key = (cleaned_name.upper(), ref.reference_type)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        confidence = ref.confidence
        if _detect_truncated_name(cleaned_name, ref.reference_type):
            confidence = min(confidence, 0.3)
            logger.info(
                'entity_ref_flagged_truncated',
                name=cleaned_name,
                reference_type=ref.reference_type,
                confidence=confidence,
            )

        result.append(
            EntityReference(
                name=cleaned_name,
                alias_type=ref.alias_type,
                reference_type=ref.reference_type,
                confidence=confidence,
            )
        )

    return result


def _build_structural_hint_block(structural_hint) -> str:
    """Build a prompt section with pre-extracted structural fields.

    When regex extraction has already found high-confidence values,
    we include them in the LLM prompt to anchor its extraction.
    """
    lines: list[str] = []
    if (
        structural_hint.tax_year
        and structural_hint.confidence.get('tax_year', 0) >= 0.6
    ):
        lines.append(f'  tax_year: {structural_hint.tax_year}')
    if structural_hint.ein and structural_hint.confidence.get('ein', 0) >= 0.6:
        lines.append(f'  EIN: {structural_hint.ein}')
    if (
        structural_hint.jurisdiction
        and structural_hint.confidence.get('jurisdiction', 0) >= 0.6
    ):
        lines.append(f'  jurisdiction: {structural_hint.jurisdiction}')
    if (
        structural_hint.form_number
        and structural_hint.confidence.get('form_number', 0) >= 0.6
    ):
        lines.append(f'  form: {structural_hint.form_number}')
    if not lines:
        return ''
    return (
        '\n\nPre-extracted fields (confirmed by document structure — '
        'use these unless you see clear evidence they are wrong):\n' + '\n'.join(lines)
    )


def _validate_metadata_against_text(
    metadata: DocumentMetadata,
    text_sample: str,
) -> DocumentMetadata:
    """Cross-validate extracted metadata against the source text.

    Clears fields that don't appear in the text (likely hallucinated).
    """
    if not text_sample:
        return metadata

    # Validate tax_year: 4-digit year should appear in the text
    if metadata.tax_year and metadata.tax_year != 0:
        year_str = str(metadata.tax_year)
        if year_str not in text_sample:
            logger.warning(
                'metadata_validation_failed_tax_year',
                tax_year=metadata.tax_year,
            )
            metadata.tax_year = 0

    # Validate doc_type via two distinct paths:
    # Path 1 — formal form/schedule name (e.g. "Form 1120-S", "Schedule K-1"):
    #   the form code should appear verbatim in the text; clear it if not found.
    # Path 2 — descriptive category (e.g. "State Compliance Workpaper", "Tax Return"):
    #   no text-presence check is possible or needed; accept as-is.
    if metadata.doc_type and re.match(
        r'^(?:Form|Schedule)\s+', metadata.doc_type, re.IGNORECASE
    ):
        form_number = re.sub(
            r'^(?:Form|Schedule)\s+', '', metadata.doc_type, flags=re.IGNORECASE
        ).strip()
        if form_number and form_number.lower() not in text_sample.lower():
            logger.warning(
                'metadata_validation_failed_doc_type',
                doc_type=metadata.doc_type,
            )
            metadata.doc_type = ''
    # else: descriptive category — accept as-is, nothing to validate against text

    # Validate jurisdiction: should be detectable in the text
    if metadata.jurisdiction and metadata.jurisdiction.lower() not in (
        'federal',
        'multi-state',
    ):
        from app.services.business_logic.jurisdiction_utils import (
            detect_states_in_text,
        )

        detected_states = detect_states_in_text(text_sample)
        if not any(metadata.jurisdiction.lower() == s.lower() for s in detected_states):
            logger.warning(
                'metadata_validation_failed_jurisdiction',
                jurisdiction=metadata.jurisdiction,
                detected_states=list(detected_states),
            )
            metadata.jurisdiction = ''

    return metadata


async def extract_document_metadata(
    docling_json: dict,
    filename: str | None = None,
    structural_hint=None,
) -> DocumentMetadata:
    """Extract metadata from a processed document using Claude Haiku.

    Gathers the first ~5000 tokens from the document's texts array,
    calls Haiku with a structured extraction prompt, and parses the
    JSON response into a DocumentMetadata object.

    When structural_hint is provided (from regex_metadata_extractor),
    high-confidence structural fields are included in the prompt as
    anchoring hints, and high-confidence regex results override LLM
    results in the final merge.

    Args:
        docling_json: Docling JSON output
        filename: Optional original filename for context
        structural_hint: Optional StructuralMetadata from regex extraction

    Returns:
        DocumentMetadata with extracted fields (defaults for missing)
    """
    if not settings.ANTHROPIC_API_KEY:
        logger.warning('anthropic_api_key_not_configured_skipping_metadata_extraction')
        return DocumentMetadata()

    is_excel = _detect_excel(docling_json)
    sheet_names = _get_sheet_names(docling_json) if is_excel else None

    # Use larger token window + multi-position sampling when structural extraction
    # is enabled (indicates a document worth investing more extraction quality in)
    sample_max = 5000 if structural_hint is not None else 2000
    use_multi_position = structural_hint is not None and not is_excel
    text_sample = _gather_text_sample(
        docling_json,
        max_tokens=sample_max,
        multi_position=use_multi_position,
    )

    if not text_sample.strip():
        logger.warning('empty_text_sample_skipping_metadata_extraction')
        return DocumentMetadata()

    prompt = _build_extraction_prompt(
        text_sample, filename, is_excel, sheet_names, docling_json
    )

    # Append structural anchoring hints to the prompt
    if structural_hint is not None:
        hint_block = _build_structural_hint_block(structural_hint)
        if hint_block:
            prompt += hint_block

    logger.info(
        'extracting_document_metadata',
        filename=filename,
        is_excel=is_excel,
        sample_length=len(text_sample),
        has_structural_hint=structural_hint is not None,
    )

    response_text = await call_haiku(
        prompt,
        max_tokens=max(settings.METADATA_EXTRACTION_MAX_TOKENS, 1024),
        model=settings.METADATA_EXTRACTION_MODEL,
        operation='document_metadata_extraction',
        metadata={
            'filename': filename,
            'is_excel': is_excel,
            'sample_length': len(text_sample),
        },
    )

    if not response_text:
        logger.warning('metadata_extraction_failed', filename=filename)
        return DocumentMetadata()

    metadata = _parse_metadata_response(response_text)

    # Cross-validate extracted metadata against the document text
    metadata = _validate_metadata_against_text(metadata, text_sample)

    metadata.entity_references = _normalize_entity_references(
        metadata.entity_references
    )

    # Merge: high-confidence regex values override LLM results
    if structural_hint is not None:
        _merge_structural_overrides(metadata, structural_hint)

    # Populate sheet_names from detection if not returned by LLM
    if is_excel and not metadata.sheet_names and sheet_names:
        metadata.sheet_names = sheet_names

    logger.info(
        'metadata_extracted',
        doc_type=metadata.doc_type,
        tax_year=metadata.tax_year,
        entity_name=metadata.entity_name,
        jurisdiction=metadata.jurisdiction,
    )

    return metadata


def _merge_structural_overrides(
    metadata: DocumentMetadata,
    structural_hint,
    override_threshold: float = 0.8,
) -> None:
    """Override LLM metadata fields with high-confidence regex results.

    Only overrides when:
    - Regex confidence >= override_threshold
    - The LLM returned an empty/zero value, OR regex confidence is very high (>=0.9)
    """
    if (
        structural_hint.tax_year
        and structural_hint.confidence.get('tax_year', 0) >= override_threshold
        and (
            not metadata.tax_year
            or structural_hint.confidence.get('tax_year', 0) >= 0.9
        )
    ):
        metadata.tax_year = structural_hint.tax_year

    if (
        structural_hint.ein
        and structural_hint.confidence.get('ein', 0) >= override_threshold
        and (not metadata.entity_id or structural_hint.confidence.get('ein', 0) >= 0.9)
    ):
        metadata.entity_id = structural_hint.ein

    if (
        structural_hint.jurisdiction
        and structural_hint.confidence.get('jurisdiction', 0) >= override_threshold
        and (
            not metadata.jurisdiction
            or structural_hint.confidence.get('jurisdiction', 0) >= 0.9
        )
    ):
        metadata.jurisdiction = structural_hint.jurisdiction

    if (
        structural_hint.form_number
        and structural_hint.confidence.get('form_number', 0) >= override_threshold
        and (
            not metadata.doc_type
            or structural_hint.confidence.get('form_number', 0) >= 0.9
        )
    ):
        metadata.doc_type = structural_hint.form_number
