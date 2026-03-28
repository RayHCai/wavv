"""Regex-based structural metadata extraction.

Scans the full text of a document (not truncated to 2000 tokens) to extract
ground-truth structural fields: tax_year, EIN, jurisdiction, and form_number.

These fields are extracted with confidence scores and used to:
1. Anchor the LLM metadata prompt (reducing hallucination)
2. Override LLM results when regex confidence is high

Runs before the LLM metadata extraction call.
"""

import re
from dataclasses import dataclass, field

import structlog
import tiktoken

from app.services.business_logic.jurisdiction_utils import (
    US_STATES,
    detect_states_in_text,
)
from app.services.business_logic.metadata_extractor import validate_and_repair_ein
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

# Minimum remaining tokens to bother with partial text
_MIN_PARTIAL_TOKENS = 50


@dataclass
class StructuralMetadata:
    """Regex-extracted structural metadata with per-field confidence."""

    tax_year: int = 0
    ein: str = ''
    jurisdiction: str = ''
    form_number: str = ''
    confidence: dict[str, float] = field(default_factory=dict)

    def has_field(self, name: str, min_confidence: float = 0.0) -> bool:
        """Check if a field has a value and meets the confidence threshold."""
        value = getattr(self, name, None)
        if not value:
            return False
        return self.confidence.get(name, 0.0) >= min_confidence


# ---------------------------------------------------------------------------
# Tax year extraction
# ---------------------------------------------------------------------------

# High confidence: explicit "Tax Year XXXX" / "Taxable Year Ending" / "For the year XXXX"
_TAX_YEAR_EXPLICIT = re.compile(
    r'(?:tax(?:able)?\s+year(?:\s+(?:ending|beginning|ended))?\s*[:.]?\s*)'
    r'(\d{4})',
    re.IGNORECASE,
)

# Medium confidence: "For (?:calendar|fiscal) year XXXX" / "YYYY Tax Return"
_TAX_YEAR_CONTEXT = re.compile(
    r'(?:'
    r'(?:for\s+(?:calendar|fiscal)\s+year\s*)'
    r'|(?:(?:calendar|fiscal)\s+year\s+(?:ending|beginning|ended)\s*)'
    r')(\d{4})',
    re.IGNORECASE,
)

# Lower confidence: "Tax Return" near a year
_TAX_YEAR_RETURN_CONTEXT = re.compile(
    r'(?:tax\s+return|income\s+tax).{0,40}(\d{4})',
    re.IGNORECASE,
)

# Low confidence: bare 4-digit year (2000-2039 range) — only used as last resort
_TAX_YEAR_BARE = re.compile(r'\b(20[0-3]\d)\b')

# Date range pattern: "01/01/2023 - 12/31/2023" or "January 1, 2023 to December 31, 2023"
_TAX_YEAR_DATE_RANGE = re.compile(
    r'(?:\d{1,2}[/\-]\d{1,2}[/\-])(\d{4})\s*(?:to|through|[-\u2013\u2014])\s*'
    r'(?:\d{1,2}[/\-]\d{1,2}[/\-])(\d{4})',
)


def _extract_tax_year(text: str) -> tuple[int, float]:
    """Extract tax year from document text.

    Returns (year, confidence). Prefers explicit labels over bare years.
    """
    # Highest confidence: explicit "Tax Year XXXX"
    m = _TAX_YEAR_EXPLICIT.search(text)
    if m:
        year = int(m.group(1))
        if 1990 <= year <= 2039:
            return year, 0.95

    # High confidence: "For calendar year XXXX"
    m = _TAX_YEAR_CONTEXT.search(text)
    if m:
        year = int(m.group(1))
        if 1990 <= year <= 2039:
            return year, 0.90

    # Medium confidence: date range — use the ending year
    m = _TAX_YEAR_DATE_RANGE.search(text)
    if m:
        end_year = int(m.group(2))
        if 1990 <= end_year <= 2039:
            return end_year, 0.80

    # Medium-low confidence: "Tax Return" near a year
    m = _TAX_YEAR_RETURN_CONTEXT.search(text)
    if m:
        year = int(m.group(1))
        if 1990 <= year <= 2039:
            return year, 0.65

    # Low confidence: most frequent bare 4-digit year in valid range
    bare_years = _TAX_YEAR_BARE.findall(text)
    if bare_years:
        from collections import Counter

        year_counts = Counter(int(y) for y in bare_years if 2000 <= int(y) <= 2039)
        if year_counts:
            most_common = year_counts.most_common(1)[0][0]
            return most_common, 0.40

    return 0, 0.0


# ---------------------------------------------------------------------------
# EIN extraction
# ---------------------------------------------------------------------------

# Standard EIN pattern: XX-XXXXXXX (with optional OCR-damaged characters)
_EIN_PATTERN = re.compile(
    r'(?:EIN|employer\s+identification\s+number|federal\s+(?:employer\s+)?id'
    r'(?:entification)?\s*(?:number|no\.?)?)\s*[:.]?\s*'
    r'([0-9OolISBZG]{2}[\s\-]?[0-9OolISBZG]{7})',
    re.IGNORECASE,
)

# Bare XX-XXXXXXX pattern (lower confidence, no label context)
_EIN_BARE = re.compile(r'\b(\d{2})-(\d{7})\b')


def _extract_ein(text: str) -> tuple[str, float]:
    """Extract EIN from document text.

    Returns (formatted_ein, confidence). Uses validate_and_repair_ein for
    OCR correction and prefix validation.
    """
    # High confidence: labeled EIN
    m = _EIN_PATTERN.search(text)
    if m:
        raw = m.group(1)
        validated = validate_and_repair_ein(raw)
        if validated:
            return validated, 0.95

    # Medium confidence: bare XX-XXXXXXX format
    for m in _EIN_BARE.finditer(text):
        raw = f'{m.group(1)}-{m.group(2)}'
        validated = validate_and_repair_ein(raw)
        if validated:
            return validated, 0.70

    return '', 0.0


# ---------------------------------------------------------------------------
# Form number extraction
# ---------------------------------------------------------------------------

# Explicit "Form XXXX" patterns
_FORM_NUMBER_PATTERN = re.compile(
    r'\bForm\s+([A-Z]{0,3}-?\d{2,5}[A-Z]?(?:-[A-Z]+)*)\b',
    re.IGNORECASE,
)

# Schedule references
_SCHEDULE_PATTERN = re.compile(
    r'\bSchedule\s+([A-Z](?:-\d+)?)\b',
    re.IGNORECASE,
)

# State-prefixed forms: CT-1120, NYC-204, CIFT-620, OR-20, etc.
_STATE_FORM_PATTERN = re.compile(
    r'\b([A-Z]{2,4}-\d{2,5}[A-Z]*(?:-[A-Z]+)*)\b',
)

# FTB forms: FTB 100, FTB 568, etc.
_FTB_FORM_PATTERN = re.compile(
    r'\bFTB\s*(\d{3,5}[A-Z]*)\b',
    re.IGNORECASE,
)

# Filename-based form detection
_FILENAME_FORM_PATTERN = re.compile(
    r'(?:^|[\\/])([A-Z]{0,4}-?\d{2,5}[A-Z]?(?:-[A-Z]+)*)\.',
    re.IGNORECASE,
)


def _extract_form_number(text: str, filename: str | None) -> tuple[str, float]:
    """Extract form number from document text and filename.

    Returns (form_number, confidence).
    """
    candidates: list[tuple[str, float]] = []

    # "Form XXXX" — highest confidence
    for m in _FORM_NUMBER_PATTERN.finditer(text):
        form = m.group(1).upper()
        # Skip if it looks like a year (4 digits, 19xx or 20xx)
        if re.fullmatch(r'(?:19|20)\d{2}', form):
            continue
        candidates.append((f'Form {form}', 0.90))

    # FTB forms
    for m in _FTB_FORM_PATTERN.finditer(text):
        candidates.append((f'FTB {m.group(1).upper()}', 0.85))

    # State-prefixed forms (only first 500 chars to avoid body matches)
    for m in _STATE_FORM_PATTERN.finditer(text[:2000]):
        form = m.group(1).upper()
        # Validate: must have a numeric component
        if re.search(r'\d', form):
            candidates.append((form, 0.75))

    # Schedule references
    for m in _SCHEDULE_PATTERN.finditer(text):
        candidates.append((f'Schedule {m.group(1).upper()}', 0.70))

    # Filename-based detection (lower confidence)
    if filename:
        m = _FILENAME_FORM_PATTERN.search(filename)
        if m:
            form = m.group(1).upper()
            if re.search(r'\d', form):
                candidates.append((form, 0.60))

    if not candidates:
        return '', 0.0

    # Return highest-confidence match
    candidates.sort(key=lambda x: x[1], reverse=True)
    return candidates[0]


# ---------------------------------------------------------------------------
# Jurisdiction extraction
# ---------------------------------------------------------------------------

# State agency names → jurisdiction mapping
_STATE_AGENCY_PATTERNS: list[tuple[re.Pattern, str]] = [
    (
        re.compile(
            r'\bDepartment\s+of\s+Revenue\s+Services\b.*\bConnecticut\b', re.IGNORECASE
        ),
        'Connecticut',
    ),
    (
        re.compile(r'\bConnecticut\b.*\bDepartment\s+of\s+Revenue\b', re.IGNORECASE),
        'Connecticut',
    ),
    (re.compile(r'\bFranchise\s+Tax\s+Board\b', re.IGNORECASE), 'California'),
    (
        re.compile(r'\bCalifornia\b.*\bFTB\b|\bFTB\b.*\bCalifornia\b', re.IGNORECASE),
        'California',
    ),
    (
        re.compile(
            r'\bNew\s+York\s+(?:State\s+)?Department\s+of\s+Taxation\b', re.IGNORECASE
        ),
        'New York',
    ),
    (re.compile(r'\bNYC\s+Department\s+of\s+Finance\b', re.IGNORECASE), 'New York'),
    (
        re.compile(r'\bIllinois\s+Department\s+of\s+Revenue\b', re.IGNORECASE),
        'Illinois',
    ),
    (re.compile(r'\bTexas\s+Comptroller\b', re.IGNORECASE), 'Texas'),
    (re.compile(r'\bMaine\s+Revenue\s+Services?\b', re.IGNORECASE), 'Maine'),
    (re.compile(r'\bOregon\s+Department\s+of\s+Revenue\b', re.IGNORECASE), 'Oregon'),
]

# Form prefix → jurisdiction (for state-prefixed forms like CT-1120, NYC-204)
_FORM_PREFIX_TO_STATE: dict[str, str] = {
    'CT': 'Connecticut',
    'NYC': 'New York',
    'NYS': 'New York',
    'NY': 'New York',
    'CA': 'California',
    'FTB': 'California',
    'IL': 'Illinois',
    'TX': 'Texas',
    'OR': 'Oregon',
    'CIFT': 'Louisiana',
    'LA': 'Louisiana',
    'ME': 'Maine',
    'MA': 'Massachusetts',
    'NJ': 'New Jersey',
    'PA': 'Pennsylvania',
    'OH': 'Ohio',
    'MI': 'Michigan',
    'MN': 'Minnesota',
    'WI': 'Wisconsin',
    'GA': 'Georgia',
    'VA': 'Virginia',
    'NC': 'North Carolina',
    'SC': 'South Carolina',
    'FL': 'Florida',
    'AZ': 'Arizona',
    'CO': 'Colorado',
    'MO': 'Missouri',
    'IN': 'Indiana',
    'KY': 'Kentucky',
    'AL': 'Alabama',
    'MS': 'Mississippi',
    'AR': 'Arkansas',
    'IA': 'Iowa',
    'KS': 'Kansas',
    'NE': 'Nebraska',
    'ND': 'North Dakota',
    'SD': 'South Dakota',
    'MT': 'Montana',
    'WY': 'Wyoming',
    'NM': 'New Mexico',
    'UT': 'Utah',
    'NV': 'Nevada',
    'ID': 'Idaho',
    'HI': 'Hawaii',
    'AK': 'Alaska',
    'WV': 'West Virginia',
    'NH': 'New Hampshire',
    'VT': 'Vermont',
    'RI': 'Rhode Island',
    'DE': 'Delaware',
    'MD': 'Maryland',
    'OK': 'Oklahoma',
    'WA': 'Washington',
}

# "State of X" pattern
_STATE_OF_PATTERN = re.compile(
    r'\bState\s+of\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\b',
)


def _extract_jurisdiction(text: str, form_number: str = '') -> tuple[str, float]:
    """Extract jurisdiction from document text and form context.

    Returns (jurisdiction_name, confidence). Title-case full name.
    """
    # Highest confidence: state agency name in header area
    header_text = text[:3000]
    for pattern, state in _STATE_AGENCY_PATTERNS:
        if pattern.search(header_text):
            return state, 0.95

    # High confidence: "State of X" in header
    m = _STATE_OF_PATTERN.search(header_text)
    if m:
        candidate = m.group(1).lower()
        if candidate in US_STATES:
            return candidate.title(), 0.90

    # Medium-high: form prefix → jurisdiction
    if form_number:
        prefix_match = re.match(r'^([A-Z]+)-', form_number.upper())
        if prefix_match:
            prefix = prefix_match.group(1)
            state = _FORM_PREFIX_TO_STATE.get(prefix)
            if state:
                return state, 0.85

    # Medium: detect states in header text
    detected = detect_states_in_text(header_text)
    if len(detected) == 1:
        return detected.pop(), 0.75
    if len(detected) > 1:
        # Multiple states found — don't pick one, low confidence
        return '', 0.30

    # Check for "Federal" / "IRS" / "Internal Revenue Service"
    if re.search(
        r'\b(?:Internal\s+Revenue\s+Service|IRS|U\.?S\.?\s+Department\s+of\s+the\s+Treasury)\b',
        header_text,
        re.IGNORECASE,
    ):
        return 'Federal', 0.85

    return '', 0.0


# ---------------------------------------------------------------------------
# Text gathering (larger window for structural extraction)
# ---------------------------------------------------------------------------


def _gather_structural_text(
    docling_json: dict,
    max_tokens: int = 5000,
) -> str:
    """Gather text from a Docling JSON for structural regex scanning.

    Similar to metadata_extractor._gather_text_sample but uses a larger
    default window since regex is cheap and more text means better extraction.
    """
    encoding = tiktoken.get_encoding('cl100k_base')

    text_parts: list[str] = []
    total_tokens = 0

    texts = docling_json.get('texts', [])
    for text_item in texts:
        text = text_item.get('text', '')
        if not text.strip():
            continue
        tokens = len(encoding.encode(text))
        if total_tokens + tokens > max_tokens:
            remaining = max_tokens - total_tokens
            if remaining > _MIN_PARTIAL_TOKENS:
                words = text.split()
                partial = []
                partial_tokens = 0
                for word in words:
                    word_tokens = len(encoding.encode(word + ' '))
                    if partial_tokens + word_tokens > remaining:
                        break
                    partial.append(word)
                    partial_tokens += word_tokens
                if partial:
                    text_parts.append(' '.join(partial))
            break
        text_parts.append(text)
        total_tokens += tokens

    # Fallback to main_text
    if not text_parts:
        main_text = docling_json.get('main_text', '')
        if main_text:
            tokens = len(encoding.encode(main_text))
            if tokens > max_tokens:
                words = main_text.split()
                partial = []
                partial_tokens = 0
                for word in words:
                    word_tokens = len(encoding.encode(word + ' '))
                    if partial_tokens + word_tokens > max_tokens:
                        break
                    partial.append(word)
                    partial_tokens += word_tokens
                text_parts.append(' '.join(partial))
            else:
                text_parts.append(main_text)

    raw = '\n\n'.join(text_parts)
    return strip_boilerplate(raw)


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------


def extract_structural_metadata(
    docling_json: dict,
    filename: str | None = None,
    max_tokens: int | None = None,
) -> StructuralMetadata:
    """Extract structural metadata using regex patterns.

    Scans a larger text window than the LLM extractor (default 5000 tokens)
    since regex is cheap. Each field is extracted independently with a
    confidence score.

    Args:
        docling_json: Docling JSON output
        filename: Optional original filename for form number detection
        max_tokens: Override max token window (default from settings)

    Returns:
        StructuralMetadata with extracted fields and confidence scores.
    """
    from app.core.config import settings

    effective_max = max_tokens or settings.STRUCTURAL_METADATA_SAMPLE_MAX_TOKENS
    text = _gather_structural_text(docling_json, max_tokens=effective_max)

    if not text.strip():
        logger.warning('empty_text_for_structural_extraction')
        return StructuralMetadata()

    tax_year, tax_year_conf = _extract_tax_year(text)
    ein, ein_conf = _extract_ein(text)
    form_number, form_conf = _extract_form_number(text, filename)
    jurisdiction, juris_conf = _extract_jurisdiction(text, form_number)

    result = StructuralMetadata(
        tax_year=tax_year,
        ein=ein,
        jurisdiction=jurisdiction,
        form_number=form_number,
        confidence={
            'tax_year': tax_year_conf,
            'ein': ein_conf,
            'jurisdiction': juris_conf,
            'form_number': form_conf,
        },
    )

    logger.info(
        'structural_metadata_extracted',
        tax_year=tax_year,
        ein=ein,
        jurisdiction=jurisdiction,
        form_number=form_number,
        confidences=result.confidence,
    )

    return result
