"""Three-stage document metadata extraction pipeline.

Stage 0 — Deterministic: regex/pattern-based extraction (zero LLM cost).
Stage 1 — Single Haiku call: classification, summary, lightweight fields.
Stage 2 — Conditional Haiku call: authority-specific fields (only for
    primary/secondary authority documents).

All LLM calls are tracked via Langfuse through the shared ``call_haiku``
infrastructure.
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from typing import Any

import structlog

from app.core.config import settings
from app.services.business_logic.haiku_helpers import call_haiku, parse_json_response
from app.services.business_logic.regex_metadata_extractor import (
    extract_structural_metadata,
)
from app.services.business_logic.text_utils import gather_docling_text

logger = structlog.get_logger()


# ---------------------------------------------------------------------------
# Result dataclass
# ---------------------------------------------------------------------------


@dataclass
class DocumentMetadataResult:
    """Complete metadata output from the three-stage pipeline."""

    # Identity
    document_id: str
    document_key: str
    source: str | None = None

    # Stage 0 — Deterministic
    raw_dates: list[str] = field(default_factory=list)
    jurisdiction: str = ''
    jurisdiction_confidence: float = 0.0
    form_number: str = ''
    form_number_confidence: float = 0.0
    proposed_vs_final: str = 'unknown'
    keywords_deterministic: list[str] = field(default_factory=list)

    # Stage 1 — LLM Classification + Summary
    document_type: str = ''
    document_type_uncertain: bool = True
    topic_labels: list[dict[str, Any]] = field(default_factory=list)
    date_interpretation: dict[str, Any] = field(default_factory=dict)
    jurisdiction_llm: str = ''
    jurisdiction_llm_uncertain: bool = True
    summary: str = ''
    keywords_llm: list[str] = field(default_factory=list)
    defined_terms: list[dict[str, Any]] = field(default_factory=list)
    scope_limitations: list[str] = field(default_factory=list)
    entities_affected: list[dict[str, Any]] = field(default_factory=list)
    conditions_tests: list[dict[str, Any]] = field(default_factory=list)

    # Stage 2 — Conditional Authority-specific (None when skipped)
    state_conformity: str | None = None
    declared_status: str | None = None
    penalties_referenced: list[str] | None = None
    related_authorities: list[str] | None = None
    superseding_authorities: list[str] | None = None
    cited_authorities: list[str] | None = None
    sunset_provisions: list[str] | None = None
    subsequent_treatment: str | None = None
    enforcement_authority: str | None = None
    compliance_requirements: list[str] | None = None
    stage2_skipped: bool = True
    stage2_skip_reason: str = ''


# ---------------------------------------------------------------------------
# Stage 0 — Deterministic extraction
# ---------------------------------------------------------------------------

# Date patterns: MM/DD/YYYY, YYYY-MM-DD, Month DD YYYY, etc.
_DATE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r'\b\d{1,2}/\d{1,2}/\d{4}\b'),
    re.compile(r'\b\d{4}-\d{2}-\d{2}\b'),
    re.compile(
        r'\b(?:January|February|March|April|May|June|July|August|September|'
        r'October|November|December)\s+\d{1,2},?\s+\d{4}\b',
        re.IGNORECASE,
    ),
    re.compile(
        r'\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2},?\s+\d{4}\b',
        re.IGNORECASE,
    ),
]

_PROPOSED_PATTERNS = re.compile(
    r'\b(?:proposed|draft|preliminary|notice of proposed rulemaking|NPRM)\b',
    re.IGNORECASE,
)
_FINAL_PATTERNS = re.compile(
    r'\b(?:final\s+(?:rule|regulation|determination)|adopted|enacted|effective)\b',
    re.IGNORECASE,
)

# Simple tax vocabulary for keyword matching
_TAX_VOCABULARY: set[str] = {
    'income tax',
    'corporate tax',
    'sales tax',
    'property tax',
    'estate tax',
    'gift tax',
    'excise tax',
    'payroll tax',
    'withholding',
    'deduction',
    'exemption',
    'credit',
    'depreciation',
    'amortization',
    'capital gains',
    'dividend',
    'interest',
    'partnership',
    'S corporation',
    'LLC',
    'consolidated return',
    'transfer pricing',
    'nexus',
    'apportionment',
    'allocation',
    'conformity',
    'filing',
    'extension',
    'penalty',
    'abatement',
    'assessment',
    'audit',
    'refund',
    'statute of limitations',
    'net operating loss',
    'NOL',
    'SALT',
    'pass-through',
    'disregarded entity',
    'withholding tax',
    'estimated tax',
    'franchise tax',
    'gross receipts',
    'value added tax',
    'VAT',
    'use tax',
    'business income',
    'unitary',
    'combined reporting',
    'tax treaty',
    'foreign tax credit',
    'GILTI',
    'FDII',
    'BEAT',
    'Subpart F',
    'CFC',
    'PFIC',
    'Section 179',
    'Section 199A',
    'bonus depreciation',
    'qualified opportunity zone',
    'like-kind exchange',
    '1031 exchange',
    'installment sale',
}


def _extract_raw_dates(text: str) -> list[str]:
    """Extract all date strings from text via regex."""
    dates: list[str] = []
    seen: set[str] = set()
    for pattern in _DATE_PATTERNS:
        for match in pattern.finditer(text):
            date_str = match.group(0).strip()
            if date_str not in seen:
                seen.add(date_str)
                dates.append(date_str)
    return dates


def _detect_proposed_vs_final(text: str) -> str:
    """Determine if document is proposed, final, or unknown."""
    header = text[:3000]
    has_proposed = bool(_PROPOSED_PATTERNS.search(header))
    has_final = bool(_FINAL_PATTERNS.search(header))
    if has_proposed and not has_final:
        return 'proposed'
    if has_final and not has_proposed:
        return 'final'
    return 'unknown'


def _extract_keywords_deterministic(text: str) -> list[str]:
    """Extract keywords by matching against tax vocabulary."""
    text_lower = text.lower()
    return sorted(kw for kw in _TAX_VOCABULARY if kw.lower() in text_lower)


def _run_stage0(
    docling_json: dict[str, Any],
    filename: str | None,
    source: str | None,
) -> dict[str, Any]:
    """Stage 0: deterministic extraction — zero LLM cost."""
    structural = extract_structural_metadata(docling_json, filename)
    text = gather_docling_text(docling_json, max_tokens=5000)

    raw_dates = _extract_raw_dates(text)
    proposed_vs_final = _detect_proposed_vs_final(text)
    keywords = _extract_keywords_deterministic(text)

    result = {
        'raw_dates': raw_dates,
        'jurisdiction': structural.jurisdiction,
        'jurisdiction_confidence': structural.confidence.get('jurisdiction', 0.0),
        'form_number': structural.form_number,
        'form_number_confidence': structural.confidence.get('form_number', 0.0),
        'proposed_vs_final': proposed_vs_final,
        'keywords_deterministic': keywords,
        'source': source,
        # Pass structural data forward for Stage 1 context
        '_tax_year': structural.tax_year,
        '_ein': structural.ein,
    }

    logger.info(
        'metadata_stage0_complete',
        jurisdiction=structural.jurisdiction,
        form_number=structural.form_number,
        proposed_vs_final=proposed_vs_final,
        date_count=len(raw_dates),
        keyword_count=len(keywords),
    )

    return result


# ---------------------------------------------------------------------------
# Stage 1 — Single Haiku call: classification + summary + lightweight fields
# ---------------------------------------------------------------------------

_STAGE1_SYSTEM = """\
You are a tax document metadata extraction assistant. Extract structured \
metadata from the provided document text. Return ONLY valid JSON — no \
markdown fences, no commentary."""

_STAGE1_PROMPT_TEMPLATE = """\
Analyze this tax/legal document and extract metadata as JSON.

Known context from deterministic analysis:
- Jurisdiction (regex): {jurisdiction} (confidence: {jurisdiction_confidence:.2f})
- Form number (regex): {form_number}
- Tax year (regex): {tax_year}
- Raw dates found: {raw_dates}

Document text:
{text_content}

Return a JSON object with these fields:

{{
  "document_type": "<type: statute, regulation, ruling, guidance, notice, \
revenue_procedure, private_letter_ruling, technical_advice_memorandum, \
article, newsletter, commentary, blog, summary, tax_return, workpaper, \
correspondence, other>",
  "document_type_uncertain": <true if classification is ambiguous>,
  "topic_labels": [
    {{"label": "<tax topic>", "uncertain": <true/false>}}
  ],
  "date_interpretation": {{
    "enacted": "<date or null>",
    "effective": "<date or null>",
    "expiration": "<date or null>",
    "clarity": "<explicit or inferred>"
  }},
  "jurisdiction": "<jurisdiction name>",
  "jurisdiction_uncertain": <true/false>,
  "summary": "<2-3 sentence summary of the document>",
  "keywords": ["<keyword1>", "<keyword2>"],
  "defined_terms": [
    {{"term": "<term>", "clarity": "<explicit or inferred>"}}
  ],
  "scope_limitations": ["<limitation1>"],
  "entities_affected": [
    {{"name": "<entity/class>", "type": "<individual, corporation, \
partnership, trust, tax-exempt, government, other>", \
"clarity": "<explicit or inferred>"}}
  ],
  "conditions_tests": [
    {{"description": "<condition or test>", "clarity": "<explicit or inferred>"}}
  ]
}}"""


async def _run_stage1(
    text_content: str,
    stage0: dict[str, Any],
    filename: str | None,
) -> dict[str, Any]:
    """Stage 1: single Haiku call for classification + summary fields."""
    prompt = _STAGE1_PROMPT_TEMPLATE.format(
        jurisdiction=stage0.get('jurisdiction', '') or 'unknown',
        jurisdiction_confidence=stage0.get('jurisdiction_confidence', 0.0),
        form_number=stage0.get('form_number', '') or 'unknown',
        tax_year=stage0.get('_tax_year', 0) or 'unknown',
        raw_dates=', '.join(stage0.get('raw_dates', [])) or 'none found',
        text_content=text_content,
    )

    response = await call_haiku(
        prompt,
        system=_STAGE1_SYSTEM,
        max_tokens=3000,
        model=settings.METADATA_EXTRACTION_MODEL,
        operation='document_metadata_stage1',
        metadata={
            'filename': filename,
            'text_length': len(text_content),
        },
    )

    if not response:
        logger.warning('metadata_stage1_empty_response', filename=filename)
        return {}

    try:
        parsed = parse_json_response(response)
        if not isinstance(parsed, dict):
            logger.warning(
                'metadata_stage1_unexpected_type', type=type(parsed).__name__
            )
            return {}
    except Exception:
        logger.warning('metadata_stage1_parse_failed', response_preview=response[:200])
        return {}

    logger.info(
        'metadata_stage1_complete',
        document_type=parsed.get('document_type', ''),
        topic_count=len(parsed.get('topic_labels', [])),
        has_summary=bool(parsed.get('summary')),
    )

    return parsed


# ---------------------------------------------------------------------------
# Stage 2 — Conditional Haiku call: authority-specific fields
# ---------------------------------------------------------------------------

# Document types that trigger Stage 2 (primary/secondary authority)
_AUTHORITY_DOCUMENT_TYPES: set[str] = {
    'statute',
    'regulation',
    'ruling',
    'guidance',
    'notice',
    'revenue_procedure',
    'private_letter_ruling',
    'technical_advice_memorandum',
}

# Document types that skip Stage 2 (commentary / non-authority)
_SKIP_STAGE2_TYPES: set[str] = {
    'article',
    'newsletter',
    'commentary',
    'blog',
    'summary',
    'tax_return',
    'workpaper',
    'correspondence',
    'other',
}

_STAGE2_SYSTEM = """\
You are a tax authority document analysis assistant. Extract authority-specific \
metadata from the provided document text. Return ONLY valid JSON — no \
markdown fences, no commentary."""

_STAGE2_PROMPT_TEMPLATE = """\
This document has been classified as: {document_type}

Analyze the document text and extract authority-specific metadata as JSON.

Document text:
{text_content}

Return a JSON object with these fields:

{{
  "state_conformity": "<description of state conformity determination, \
or empty string if not applicable>",
  "declared_status": "<active, superseded, withdrawn, or empty string>",
  "penalties_referenced": ["<penalty description>"],
  "related_authorities": ["<citation string>"],
  "superseding_authorities": ["<citation string of authority that \
supersedes this document>"],
  "cited_authorities": ["<citation string>"],
  "sunset_provisions": ["<sunset/expiration provision description>"],
  "subsequent_treatment": "<description of how this authority has been \
treated subsequently, or empty string>",
  "enforcement_authority": "<agency/body with enforcement power, \
or empty string>",
  "compliance_requirements": ["<compliance requirement description>"]
}}

For each field, only include items explicitly stated or clearly implied \
in the text. Use empty strings or empty arrays when not found."""


def _should_run_stage2(document_type: str) -> tuple[bool, str]:
    """Determine whether Stage 2 should run based on document type."""
    doc_type_lower = document_type.lower().strip()
    if doc_type_lower in _AUTHORITY_DOCUMENT_TYPES:
        return True, ''
    if doc_type_lower in _SKIP_STAGE2_TYPES:
        return False, f'document_type "{document_type}" is non-authority'
    # Unknown type — skip conservatively
    return False, f'document_type "{document_type}" not in authority list'


async def _run_stage2(
    text_content: str,
    document_type: str,
    filename: str | None,
) -> dict[str, Any]:
    """Stage 2: conditional Haiku call for authority-specific fields."""
    prompt = _STAGE2_PROMPT_TEMPLATE.format(
        document_type=document_type,
        text_content=text_content,
    )

    response = await call_haiku(
        prompt,
        system=_STAGE2_SYSTEM,
        max_tokens=2500,
        model=settings.METADATA_EXTRACTION_MODEL,
        operation='document_metadata_stage2',
        metadata={
            'filename': filename,
            'document_type': document_type,
            'text_length': len(text_content),
        },
    )

    if not response:
        logger.warning('metadata_stage2_empty_response', filename=filename)
        return {}

    try:
        parsed = parse_json_response(response)
        if not isinstance(parsed, dict):
            logger.warning(
                'metadata_stage2_unexpected_type', type=type(parsed).__name__
            )
            return {}
    except Exception:
        logger.warning('metadata_stage2_parse_failed', response_preview=response[:200])
        return {}

    logger.info(
        'metadata_stage2_complete',
        declared_status=parsed.get('declared_status', ''),
        cited_count=len(parsed.get('cited_authorities', [])),
        penalty_count=len(parsed.get('penalties_referenced', [])),
    )

    return parsed


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------


async def extract_document_metadata_pipeline(
    docling_json: dict[str, Any],
    document_id: str,
    document_key: str,
    filename: str | None = None,
    source: str | None = None,
) -> DocumentMetadataResult:
    """Run the three-stage metadata extraction pipeline.

    Args:
        docling_json: Parsed Docling JSON output for the document.
        document_id: Unique document identifier.
        document_key: S3 key for the document.
        filename: Optional original filename.
        source: Optional source identifier (e.g. 'upload', 'sharepoint').

    Returns:
        Complete metadata result from all stages.
    """
    # --- Stage 0: deterministic ---
    stage0 = _run_stage0(docling_json, filename, source)

    # Gather text for LLM stages (larger budget than Stage 0)
    text_content = gather_docling_text(docling_json, max_tokens=8000)
    if not text_content.strip():
        logger.warning(
            'metadata_pipeline_empty_text',
            document_id=document_id,
            document_key=document_key,
        )
        return DocumentMetadataResult(
            document_id=document_id,
            document_key=document_key,
            source=source,
            **{k: v for k, v in stage0.items() if not k.startswith('_')},
            stage2_skip_reason='empty document text',
        )

    # --- Stage 1: LLM classification + summary ---
    stage1 = await _run_stage1(text_content, stage0, filename)

    document_type = stage1.get('document_type', '')

    # --- Stage 2: conditional authority-specific ---
    should_run, skip_reason = _should_run_stage2(document_type)

    stage2: dict[str, Any] = {}
    stage2_skipped = True
    stage2_skip_reason = skip_reason

    if should_run:
        stage2 = await _run_stage2(text_content, document_type, filename)
        stage2_skipped = not bool(stage2)
        stage2_skip_reason = '' if stage2 else 'stage2 returned empty response'

    # --- Assemble result ---
    result = DocumentMetadataResult(
        # Identity
        document_id=document_id,
        document_key=document_key,
        source=source,
        # Stage 0
        raw_dates=stage0.get('raw_dates', []),
        jurisdiction=stage0.get('jurisdiction', ''),
        jurisdiction_confidence=stage0.get('jurisdiction_confidence', 0.0),
        form_number=stage0.get('form_number', ''),
        form_number_confidence=stage0.get('form_number_confidence', 0.0),
        proposed_vs_final=stage0.get('proposed_vs_final', 'unknown'),
        keywords_deterministic=stage0.get('keywords_deterministic', []),
        # Stage 1
        document_type=document_type,
        document_type_uncertain=stage1.get('document_type_uncertain', True),
        topic_labels=stage1.get('topic_labels', []),
        date_interpretation=stage1.get('date_interpretation', {}),
        jurisdiction_llm=stage1.get('jurisdiction', ''),
        jurisdiction_llm_uncertain=stage1.get('jurisdiction_uncertain', True),
        summary=stage1.get('summary', ''),
        keywords_llm=stage1.get('keywords', []),
        defined_terms=stage1.get('defined_terms', []),
        scope_limitations=stage1.get('scope_limitations', []),
        entities_affected=stage1.get('entities_affected', []),
        conditions_tests=stage1.get('conditions_tests', []),
        # Stage 2
        state_conformity=stage2.get('state_conformity'),
        declared_status=stage2.get('declared_status'),
        penalties_referenced=stage2.get('penalties_referenced'),
        related_authorities=stage2.get('related_authorities'),
        superseding_authorities=stage2.get('superseding_authorities'),
        cited_authorities=stage2.get('cited_authorities'),
        sunset_provisions=stage2.get('sunset_provisions'),
        subsequent_treatment=stage2.get('subsequent_treatment'),
        enforcement_authority=stage2.get('enforcement_authority'),
        compliance_requirements=stage2.get('compliance_requirements'),
        stage2_skipped=stage2_skipped,
        stage2_skip_reason=stage2_skip_reason,
    )

    logger.info(
        'metadata_pipeline_complete',
        document_id=document_id,
        document_type=document_type,
        stage2_skipped=stage2_skipped,
        metadata=asdict(result),
    )

    return result
