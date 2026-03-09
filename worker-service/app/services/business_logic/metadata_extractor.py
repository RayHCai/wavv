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

logger = structlog.get_logger()

# Minimum remaining tokens to bother with partial text
MIN_PARTIAL_TOKENS = 50

# Boilerplate patterns stripped from text before LLM extraction to prevent
# barcodes, URLs, revision codes etc. from being mistaken for metadata values.
_BARCODE_PATTERN = re.compile(r'\b[A-Z0-9]*\d{4}V\d{2,}\d*\b')
_URL_PATTERN = re.compile(r'https?://\S+|portal\.\S+\.\S+/\S*', re.IGNORECASE)
_REV_PATTERN = re.compile(r'\(?\s*Rev\.?\s*\d{1,2}/\d{2,4}\s*\)?', re.IGNORECASE)
_PAGE_FOOTER_PATTERN = re.compile(r'\bPage\s+\d+\s+of\s+\d+\b', re.IGNORECASE)

_PRE_EXTRACTION_PATTERNS = [
    _BARCODE_PATTERN,
    _URL_PATTERN,
    _REV_PATTERN,
    _PAGE_FOOTER_PATTERN,
]


def _strip_boilerplate_for_extraction(text: str) -> str:
    """Remove barcode strings, URLs, and other noise before LLM extraction."""
    result = text
    for pattern in _PRE_EXTRACTION_PATTERNS:
        result = pattern.sub('', result)
    result = re.sub(r'[ \t]{2,}', ' ', result)
    result = re.sub(r'\n\s*\n\s*\n+', '\n\n', result)
    return result.strip()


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
  "binder_code": "The workpaper or engagement binder identifier (e.g., 'C0002161', 'CUMI'). This is NOT a tax registration number, EIN, SSN, CT-reg number, or state ID — those belong in entity_id. A binder code groups related workpapers together. Empty string if not found."
}}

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
  "binder_code": "The workpaper or engagement binder identifier(s) (e.g., 'C0002161', 'CUMI'). This is NOT a tax registration number, EIN, SSN, CT-reg number, or state ID — those belong in entity_id. A binder code groups related workpapers together. For workbooks with multiple binders, list all separated by comma. Empty string if not found."
}}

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
    return _strip_boilerplate_for_extraction(raw)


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
    # Strip markdown code fences if present
    cleaned = response_text.strip()
    if cleaned.startswith('```'):
        lines = cleaned.split('\n')
        # Remove first line (```json or ```) and last line (```)
        lines = [ln for ln in lines if not ln.strip().startswith('```')]
        cleaned = '\n'.join(lines)

    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        logger.warning('metadata_json_parse_failed', response=response_text[:200])
        return DocumentMetadata()

    # Handle tax_year as string or int
    tax_year = data.get('tax_year', 0)
    if isinstance(tax_year, str):
        try:
            tax_year = int(tax_year)
        except (ValueError, TypeError):
            tax_year = 0

    return DocumentMetadata(
        doc_type=str(data.get('doc_type', '')),
        doc_description=str(data.get('doc_description', '')),
        entity_name=str(data.get('entity_name', '')),
        entity_id=str(data.get('entity_id', '')),
        tax_year=tax_year,
        jurisdiction=str(data.get('jurisdiction', '')),
        filing_period_start=str(data.get('filing_period_start', '')),
        filing_period_end=str(data.get('filing_period_end', '')),
        sheet_names=data.get('sheet_names', []) or [],
        sheet_purpose=str(data.get('sheet_purpose', '')),
        document_number=str(data.get('document_number', '')),
        filer_code=str(data.get('filer_code', '')),
        binder_code=str(data.get('binder_code', '')),
    )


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
    import anthropic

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

    try:
        async with anthropic.AsyncAnthropic(
            api_key=settings.ANTHROPIC_API_KEY
        ) as client:
            response = await client.messages.create(
                model=settings.METADATA_EXTRACTION_MODEL,
                max_tokens=settings.METADATA_EXTRACTION_MAX_TOKENS,
                messages=[{'role': 'user', 'content': prompt}],
            )

        response_text = response.content[0].text
        metadata = _parse_metadata_response(response_text)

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

    except Exception as e:
        logger.warning(
            'metadata_extraction_failed',
            error=str(e),
            filename=filename,
        )
        return DocumentMetadata()
    else:
        return metadata
