"""Document-type classifier for routing documents to specialized pipelines.

Two-phase classification:
1. Fast heuristic pass on first ~500 tokens + filename
2. Haiku LLM fallback when heuristic confidence is below threshold

Categories:
- tax_return: Standard tax returns and schedules
- workpaper: Tax provision workpapers, reconciliations, roll-forwards
- correspondence: IRS/state notices, letters, emails
- spreadsheet_schedule: Excel workbooks, CSV data, financial schedules
- unknown: Cannot be classified — conservative defaults apply
"""

import re
from dataclasses import dataclass

import structlog
import tiktoken

from app.core.config import settings
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

# Category constants
CAT_TAX_RETURN = 'tax_return'
CAT_WORKPAPER = 'workpaper'
CAT_CORRESPONDENCE = 'correspondence'
CAT_SPREADSHEET = 'spreadsheet_schedule'
CAT_UNKNOWN = 'unknown'

ALL_CATEGORIES = {
    CAT_TAX_RETURN,
    CAT_WORKPAPER,
    CAT_CORRESPONDENCE,
    CAT_SPREADSHEET,
    CAT_UNKNOWN,
}


@dataclass
class ClassificationResult:
    """Result of document-type classification."""

    doc_category: str  # One of the CAT_* constants
    confidence: float  # 0.0-1.0
    method: str  # 'heuristic' or 'llm'


# ---------------------------------------------------------------------------
# Heuristic pattern sets
# ---------------------------------------------------------------------------

# Tax return indicators (high weight)
_TAX_RETURN_PATTERNS: list[re.Pattern] = [
    re.compile(r'\bForm\s+\d{3,4}', re.IGNORECASE),
    re.compile(r'\bSchedule\s+[A-Z](?:-\d+)?\b', re.IGNORECASE),
    re.compile(r'\btax\s+return\b', re.IGNORECASE),
    re.compile(r'\bDepartment\s+of\s+the\s+Treasury\b', re.IGNORECASE),
    re.compile(r'\bInternal\s+Revenue\s+Service\b', re.IGNORECASE),
    re.compile(r'\bOMB\s+No\.\s*\d', re.IGNORECASE),
    re.compile(r'\bTaxable\s+(?:year|income)\b', re.IGNORECASE),
    re.compile(r'\b[A-Z]{2}-\d{3,5}\b'),  # State form numbers like CT-1120
    re.compile(r'\bFTB\s*\d{3,5}\b', re.IGNORECASE),
    re.compile(r'\bCIFT-\d+\b', re.IGNORECASE),
]

# Correspondence indicators
_CORRESPONDENCE_PATTERNS: list[re.Pattern] = [
    re.compile(r'\bDear\s+', re.IGNORECASE),
    re.compile(r'\bRE:\s+', re.IGNORECASE),
    re.compile(r'\bSincerely\b', re.IGNORECASE),
    re.compile(r'\bNotice\s+(?:CP|LT)\d+', re.IGNORECASE),
    re.compile(r'\bTo\s+Whom\s+It\s+May\s+Concern\b', re.IGNORECASE),
    re.compile(r'\bResponse\s+Due\s+Date\b', re.IGNORECASE),
    re.compile(r'\bRegards\b', re.IGNORECASE),
    re.compile(r'\bOriginal\s+Message\b', re.IGNORECASE),
    re.compile(r'\bForwarded\s+(?:message|by)\b', re.IGNORECASE),
    re.compile(r'\bFrom:\s+\S', re.IGNORECASE),
    re.compile(r'\bSubject:\s+\S', re.IGNORECASE),
]

# Workpaper indicators
_WORKPAPER_PATTERNS: list[re.Pattern] = [
    re.compile(r'\bwork\s*paper\b', re.IGNORECASE),
    re.compile(r'\bPrepared\s+by\b', re.IGNORECASE),
    re.compile(r'\bTickmark\b', re.IGNORECASE),
    re.compile(r'\broll\s+forward\b', re.IGNORECASE),
    re.compile(r'\breconciliation\b', re.IGNORECASE),
    re.compile(r'\bWP\s*#\b', re.IGNORECASE),
    re.compile(r'\btax\s+provision\b', re.IGNORECASE),
    re.compile(r'\bdeferred\s+tax\b', re.IGNORECASE),
    re.compile(r'\bASC\s+740\b', re.IGNORECASE),
    re.compile(r'\bFIN\s+48\b', re.IGNORECASE),
    re.compile(r'\bReviewed\s+by\b', re.IGNORECASE),
]


def _score_patterns(text: str, patterns: list[re.Pattern]) -> float:
    """Score text against a set of patterns. Returns 0.0-1.0."""
    if not text:
        return 0.0
    hits = sum(1 for p in patterns if p.search(text))
    # Normalize: 3+ hits → full score
    return min(hits / 3.0, 1.0)


def _check_filename(filename: str | None) -> str | None:
    """Infer category from filename extension or naming patterns."""
    if not filename:
        return None
    lower = filename.lower()

    # Excel files
    if any(lower.endswith(ext) for ext in ('.xlsx', '.xls', '.csv', '.xlsm', '.xlsb')):
        return CAT_SPREADSHEET

    # Workpaper naming conventions
    if re.search(
        r'(?:work\s*paper|WP[_\-\s]?\d|provision|reconcil)', lower, re.IGNORECASE
    ):
        return CAT_WORKPAPER

    # Correspondence naming
    if re.search(r'(?:notice|letter|correspondence|CP\d|LT\d)', lower, re.IGNORECASE):
        return CAT_CORRESPONDENCE

    return None


def classify_document_heuristic(
    text_sample: str,
    filename: str | None = None,
    is_excel: bool = False,
) -> ClassificationResult:
    """Phase 1: Fast heuristic classification on text + filename.

    Args:
        text_sample: First ~500 tokens of document text
        filename: Original filename (if available)
        is_excel: Whether the document was processed as Excel

    Returns:
        ClassificationResult with category and confidence
    """
    # Excel → spreadsheet (highest confidence)
    if is_excel:
        return ClassificationResult(
            doc_category=CAT_SPREADSHEET,
            confidence=0.95,
            method='heuristic',
        )

    # Filename-based detection
    filename_category = _check_filename(filename)
    if filename_category == CAT_SPREADSHEET:
        return ClassificationResult(
            doc_category=CAT_SPREADSHEET,
            confidence=0.90,
            method='heuristic',
        )

    # Score each category
    tax_score = _score_patterns(text_sample, _TAX_RETURN_PATTERNS)
    corr_score = _score_patterns(text_sample, _CORRESPONDENCE_PATTERNS)
    wp_score = _score_patterns(text_sample, _WORKPAPER_PATTERNS)

    # Apply filename boost (0.15 bonus)
    if filename_category == CAT_WORKPAPER:
        wp_score = min(wp_score + 0.15, 1.0)
    elif filename_category == CAT_CORRESPONDENCE:
        corr_score = min(corr_score + 0.15, 1.0)

    # Find winner
    scores = {
        CAT_TAX_RETURN: tax_score,
        CAT_CORRESPONDENCE: corr_score,
        CAT_WORKPAPER: wp_score,
    }
    best_cat = max(scores, key=scores.get)
    best_score = scores[best_cat]

    # Require minimum confidence to classify
    if best_score < 0.3:
        return ClassificationResult(
            doc_category=CAT_UNKNOWN,
            confidence=1.0 - best_score,
            method='heuristic',
        )

    # Scale to confidence: 0.3 → 0.5 confidence, 1.0 → 0.95
    confidence = 0.5 + (best_score - 0.3) * (0.45 / 0.7)

    return ClassificationResult(
        doc_category=best_cat,
        confidence=min(confidence, 0.95),
        method='heuristic',
    )


# ---------------------------------------------------------------------------
# LLM fallback
# ---------------------------------------------------------------------------

_CLASSIFICATION_LLM_PROMPT = """\
Classify this document into one of these categories:
- tax_return: Tax returns, schedules, forms filed with tax authorities
- workpaper: Tax provision workpapers, reconciliations, supporting calculations
- correspondence: Letters, notices, emails from/to tax authorities or clients
- spreadsheet_schedule: Financial spreadsheets, data tables, schedules
- unknown: Cannot determine the document type

Document filename: {filename}

Document text (first portion):
---
{text_sample}
---

Return ONLY a JSON object:
{{"doc_category": "one of the categories above", "confidence": 0.0-1.0}}"""


async def _classify_document_llm(
    text_sample: str,
    filename: str | None,
) -> ClassificationResult | None:
    """Phase 2: Haiku LLM classification fallback.

    Returns None if the LLM call fails.
    """
    from app.services.business_logic.haiku_helpers import (
        call_haiku,
        parse_json_response,
    )

    prompt = _CLASSIFICATION_LLM_PROMPT.format(
        filename=filename or 'unknown',
        text_sample=text_sample[:2000],
    )

    response = await call_haiku(
        prompt,
        max_tokens=256,
        model=settings.FORM_DETECTION_MODEL,
        operation='document_type_classification',
        metadata={'filename': filename},
    )

    if not response:
        return None

    try:
        parsed = parse_json_response(response)
        if not isinstance(parsed, dict):
            return None

        category = str(parsed.get('doc_category', '')).lower().strip()
        if category not in ALL_CATEGORIES:
            category = CAT_UNKNOWN

        confidence = float(parsed.get('confidence', 0.5))
        confidence = max(0.0, min(1.0, confidence))

        return ClassificationResult(
            doc_category=category,
            confidence=confidence,
            method='llm',
        )
    except Exception:
        logger.warning('doc_classification_llm_parse_failed', response=response[:200])
        return None


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------


def _gather_classification_text(
    docling_json: dict,
    max_tokens: int = 500,
) -> str:
    """Gather a small text sample for classification (fast, cheap)."""
    encoding = tiktoken.get_encoding('cl100k_base')
    text_parts: list[str] = []
    total_tokens = 0

    for text_item in docling_json.get('texts', []):
        text = text_item.get('text', '')
        if not text.strip():
            continue
        tokens = len(encoding.encode(text))
        if total_tokens + tokens > max_tokens:
            remaining = max_tokens - total_tokens
            if remaining > 30:
                words = text.split()
                partial = []
                partial_tokens = 0
                for word in words:
                    wt = len(encoding.encode(word + ' '))
                    if partial_tokens + wt > remaining:
                        break
                    partial.append(word)
                    partial_tokens += wt
                if partial:
                    text_parts.append(' '.join(partial))
            break
        text_parts.append(text)
        total_tokens += tokens

    if not text_parts:
        main_text = docling_json.get('main_text', '')
        if main_text:
            text_parts.append(main_text[:2000])

    raw = '\n\n'.join(text_parts)
    return strip_boilerplate(raw)


async def classify_document(
    docling_json: dict,
    filename: str | None = None,
) -> ClassificationResult:
    """Two-phase document classification.

    Phase 1: Fast heuristic on ~500 tokens + filename
    Phase 2: Haiku LLM fallback when heuristic confidence < threshold

    Args:
        docling_json: Docling JSON output
        filename: Optional original filename

    Returns:
        ClassificationResult with category, confidence, and method
    """
    is_excel = bool(
        'sheets' in docling_json.get('metadata', {})
        or 'sheet_names' in docling_json.get('metadata', {})
    )

    text_sample = _gather_classification_text(docling_json)

    # Phase 1: Heuristic
    result = classify_document_heuristic(text_sample, filename, is_excel)

    logger.info(
        'document_classified_heuristic',
        category=result.doc_category,
        confidence=result.confidence,
        filename=filename,
    )

    # Phase 2: LLM fallback if low confidence
    threshold = settings.DOC_TYPE_CLASSIFIER_CONFIDENCE_THRESHOLD
    if (
        result.confidence < threshold
        and settings.ENABLE_DOC_TYPE_CLASSIFIER
        and settings.ANTHROPIC_API_KEY
    ):
        llm_result = await _classify_document_llm(text_sample, filename)
        if llm_result and llm_result.confidence >= threshold:
            logger.info(
                'document_classified_llm_override',
                heuristic_category=result.doc_category,
                heuristic_confidence=result.confidence,
                llm_category=llm_result.doc_category,
                llm_confidence=llm_result.confidence,
            )
            return llm_result

    return result
