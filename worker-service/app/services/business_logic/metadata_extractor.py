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
from app.services.business_logic.haiku_helpers import call_haiku, parse_json_response
from app.services.business_logic.jurisdiction_utils import US_STATE_ABBREVS, US_STATES
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

# Minimum remaining tokens to bother with partial text
MIN_PARTIAL_TOKENS = 50

# Standard EIN length (digits only, before formatting as XX-XXXXXXX)
EIN_DIGIT_COUNT = 9

# Valid special jurisdiction values (not a US state name or abbreviation)
_VALID_SPECIAL_JURISDICTIONS = {'federal', 'multi-state'}


def _validate_jurisdiction(raw: str) -> str:
    """Return the jurisdiction if it's a valid US state or special value, else ''."""
    if not raw:
        return ''
    lower = raw.strip().lower()
    if lower in _VALID_SPECIAL_JURISDICTIONS:
        return raw.strip()
    # Accept full state names (e.g. "Connecticut")
    if lower in US_STATES:
        return lower.title()
    # Accept 2-letter abbreviations (e.g. "CT")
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
) -> str:
    """Gather the first ~max_tokens of text from a Docling JSON output."""
    encoding = tiktoken.get_encoding('cl100k_base')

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

    return DocumentMetadata(
        doc_type=str(data.get('doc_type', '')),
        doc_description=str(data.get('doc_description', '')),
        entity_name=str(data.get('entity_name', '')),
        entity_id=str(data.get('entity_id', '')),
        tax_year=tax_year,
        jurisdiction=_validate_jurisdiction(str(data.get('jurisdiction', ''))),
        filing_period_start=str(data.get('filing_period_start', '')),
        filing_period_end=str(data.get('filing_period_end', '')),
        sheet_names=data.get('sheet_names', []) or [],
        sheet_purpose=str(data.get('sheet_purpose', '')),
        document_number=str(data.get('document_number', '')),
        filer_code=str(data.get('filer_code', '')),
        binder_code=str(data.get('binder_code', '')),
        entity_references=entity_refs,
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


def _is_government_agency(name: str) -> bool:
    """Return True if the name matches a known government agency or tax authority."""
    upper = name.upper()
    if upper in _GOVERNMENT_AGENCY_EXACT:
        return True
    return any(sub in upper for sub in _GOVERNMENT_AGENCY_SUBSTRINGS)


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

        # Normalize EINs to XX-XXXXXXX format
        if ref.reference_type == 'ein':
            digits = re.sub(r'\D', '', cleaned_name)
            if len(digits) == EIN_DIGIT_COUNT:
                cleaned_name = f'{digits[:2]}-{digits[2:]}'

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


async def extract_document_metadata(
    docling_json: dict,
    filename: str | None = None,
) -> DocumentMetadata:
    """Extract metadata from a processed document using Claude Haiku.

    Gathers the first ~2000 tokens from the document's texts array,
    calls Haiku with a structured extraction prompt, and parses the
    JSON response into a DocumentMetadata object.

    Args:
        docling_json: Docling JSON output
        filename: Optional original filename for context

    Returns:
        DocumentMetadata with extracted fields (defaults for missing)
    """
    if not settings.ANTHROPIC_API_KEY:
        logger.warning('anthropic_api_key_not_configured_skipping_metadata_extraction')
        return DocumentMetadata()

    is_excel = _detect_excel(docling_json)
    sheet_names = _get_sheet_names(docling_json) if is_excel else None

    text_sample = _gather_text_sample(docling_json, max_tokens=2000)

    if not text_sample.strip():
        logger.warning('empty_text_sample_skipping_metadata_extraction')
        return DocumentMetadata()

    prompt = _build_extraction_prompt(
        text_sample, filename, is_excel, sheet_names, docling_json
    )

    logger.info(
        'extracting_document_metadata',
        filename=filename,
        is_excel=is_excel,
        sample_length=len(text_sample),
    )

    response_text = await call_haiku(
        prompt,
        max_tokens=max(settings.METADATA_EXTRACTION_MAX_TOKENS, 1024),
        model=settings.METADATA_EXTRACTION_MODEL,
    )

    if not response_text:
        logger.warning('metadata_extraction_failed', filename=filename)
        return DocumentMetadata()

    metadata = _parse_metadata_response(response_text)
    metadata.entity_references = _normalize_entity_references(
        metadata.entity_references
    )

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
