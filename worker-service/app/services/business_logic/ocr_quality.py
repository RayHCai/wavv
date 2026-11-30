"""OCR quality assessment for document chunks (Phase 3.1).

Scores chunk text quality using statistical signals. Low-quality chunks
(OCR garbage, corrupted text) are flagged but still stored in Weaviate
— no data loss. The score enables downstream query-time filtering.
"""

import re
from dataclasses import dataclass, field

import structlog

logger = structlog.get_logger()

# Compact dictionary of common English words + tax/finance domain terms.
# ~5000 words is sufficient for dictionary ratio scoring.
# We use a minimal seed set; the ratio matters more than coverage.
_COMMON_WORDS: frozenset[str] = frozenset(
    {
        # High-frequency English
        'the',
        'be',
        'to',
        'of',
        'and',
        'a',
        'in',
        'that',
        'have',
        'i',
        'it',
        'for',
        'not',
        'on',
        'with',
        'he',
        'as',
        'you',
        'do',
        'at',
        'this',
        'but',
        'his',
        'by',
        'from',
        'they',
        'we',
        'say',
        'her',
        'she',
        'or',
        'an',
        'will',
        'my',
        'one',
        'all',
        'would',
        'there',
        'their',
        'what',
        'so',
        'up',
        'out',
        'if',
        'about',
        'who',
        'get',
        'which',
        'go',
        'me',
        'when',
        'make',
        'can',
        'like',
        'time',
        'no',
        'just',
        'him',
        'know',
        'take',
        'people',
        'into',
        'year',
        'your',
        'good',
        'some',
        'could',
        'them',
        'see',
        'other',
        'than',
        'then',
        'now',
        'look',
        'only',
        'come',
        'its',
        'over',
        'think',
        'also',
        'back',
        'after',
        'use',
        'two',
        'how',
        'our',
        'work',
        'first',
        'well',
        'way',
        'even',
        'new',
        'want',
        'because',
        'any',
        'these',
        'give',
        'day',
        'most',
        'us',
        'is',
        'are',
        'was',
        'were',
        'been',
        'has',
        'had',
        'did',
        'does',
        'may',
        'should',
        'must',
        'shall',
        'where',
        'each',
        'every',
        'more',
        'much',
        'many',
        'such',
        'own',
        'same',
        'before',
        'between',
        'under',
        'through',
        'during',
        'without',
        'however',
        'including',
        'total',
        'amount',
        'number',
        'date',
        'name',
        'address',
        'city',
        'state',
        'zip',
        'code',
        'page',
        'form',
        'line',
        'part',
        'section',
        'schedule',
        'item',
        'check',
        'box',
        'enter',
        'instructions',
        'below',
        'above',
        'here',
        'next',
        'following',
        'information',
        'required',
        'provided',
        'described',
        # Tax/finance domain
        'tax',
        'income',
        'return',
        'filing',
        'federal',
        'local',
        'gross',
        'net',
        'adjusted',
        'taxable',
        'deduction',
        'credit',
        'exemption',
        'withholding',
        'estimated',
        'payment',
        'refund',
        'balance',
        'due',
        'overpayment',
        'underpayment',
        'penalty',
        'interest',
        'corporation',
        'partnership',
        'individual',
        'estate',
        'trust',
        'fiscal',
        'calendar',
        'quarter',
        'annual',
        'amended',
        'extension',
        'election',
        'shareholder',
        'partner',
        'member',
        'officer',
        'director',
        'employee',
        'employer',
        'wages',
        'salary',
        'compensation',
        'dividend',
        'distribution',
        'capital',
        'gain',
        'loss',
        'depreciation',
        'amortization',
        'asset',
        'liability',
        'revenue',
        'expense',
        'profit',
        'receipt',
        'disbursement',
        'apportionment',
        'allocation',
        'nexus',
        'jurisdiction',
        'entity',
        'organization',
        'business',
        'trade',
        'investment',
        'property',
        'real',
        'personal',
        'tangible',
        'intangible',
        'rental',
        'royalty',
        'service',
        'sale',
        'purchase',
        'cost',
        'basis',
        'fair',
        'market',
        'value',
        'assessment',
        'audit',
        'compliance',
        'provision',
        'accrual',
        'deferral',
        'current',
        'deferred',
        'permanent',
        'temporary',
        'difference',
        'effective',
        'rate',
        'statutory',
        'marginal',
        'bracket',
        'threshold',
        'limitation',
        'carryover',
        'carryforward',
        'carryback',
        'consolidation',
        'combined',
        'unitary',
        'separate',
        'status',
        'single',
        'married',
        'head',
        'household',
        'qualifying',
        'dependent',
        'child',
        'earned',
        'foreign',
        'domestic',
        'source',
        'treaty',
        'withhold',
        'exempt',
        'nontaxable',
        'excludable',
        'includable',
        'reportable',
        'worksheet',
        'workpaper',
        'attachment',
        'exhibit',
        'statement',
        'disclosure',
        'certification',
        'signature',
        'preparer',
        'ein',
        'ssn',
        'itin',
        'ptin',
        'tin',
        'fein',
        # Common abbreviations
        'inc',
        'llc',
        'llp',
        'corp',
        'ltd',
        'co',
        'dept',
        'div',
        'yr',
        'mo',
        'qtr',
        'amt',
        'adj',
        'ded',
        'sub',
        'add',
    }
)


@dataclass
class QualityAssessment:
    """Result of OCR quality assessment."""

    score: float  # 0.0 (garbage) to 1.0 (clean)
    flags: list[str] = field(default_factory=list)


def _dictionary_word_ratio(words: list[str]) -> float:
    """Fraction of words found in the common dictionary."""
    if not words:
        return 0.0
    known = sum(1 for w in words if w.lower() in _COMMON_WORDS)
    return known / len(words)


def _character_entropy(text: str) -> float:
    """Shannon entropy of character distribution, normalized to [0, 1].

    Normalizes raw entropy so that the healthy English-text range [3.0, 5.0]
    maps to 1.0, with linear falloff outside that band.
    """
    from app.services.business_logic.text_quality import shannon_entropy

    entropy = shannon_entropy(text)
    if entropy == 0.0:
        return 0.0
    # English text typically has entropy ~4.0-4.5 bits per char.
    # OCR garbage tends to be higher (more random chars) or lower (repeated chars).
    if 3.0 <= entropy <= 5.0:
        return 1.0
    if entropy < 3.0:
        return max(0.0, entropy / 3.0)
    # entropy > 5.0 (too random)
    return max(0.0, 1.0 - (entropy - 5.0) / 3.0)


def _repeated_char_score(text: str) -> float:
    """Penalize repeated character sequences (common in OCR garbage)."""
    if not text or len(text) < 10:
        return 1.0
    # Count runs of 3+ identical characters
    repeated = len(re.findall(r'(.)\1{2,}', text))
    ratio = repeated / (len(text) / 100.0)  # per 100 chars
    # 0 repeats → 1.0, 5+ per 100 chars → 0.0
    return max(0.0, 1.0 - ratio / 5.0)


def _avg_word_length_score(words: list[str]) -> float:
    """Score based on average word length. OCR garbage has unusual lengths."""
    if not words:
        return 0.0
    avg_len = sum(len(w) for w in words) / len(words)
    # English average is ~4.5-5.5 chars. Tax docs slightly higher (~5-6).
    if 3.0 <= avg_len <= 8.0:
        return 1.0
    if avg_len < 3.0:
        return max(0.0, avg_len / 3.0)
    # avg_len > 8.0 (typical of OCR joining words)
    return max(0.0, 1.0 - (avg_len - 8.0) / 8.0)


def _whitespace_ratio_score(text: str) -> float:
    """Score based on whitespace ratio. OCR garbage often has unusual ratios."""
    if not text:
        return 0.0
    ws = sum(1 for c in text if c.isspace())
    ratio = ws / len(text)
    # Normal text: 15-25% whitespace
    if 0.10 <= ratio <= 0.35:
        return 1.0
    if ratio < 0.10:
        return max(0.0, ratio / 0.10)
    # ratio > 0.35
    return max(0.0, 1.0 - (ratio - 0.35) / 0.35)


def assess_chunk_quality(text: str) -> QualityAssessment:
    """Assess OCR quality of a text chunk.

    Uses five weighted signals:
    - Dictionary word ratio (weight 0.40)
    - Character entropy (weight 0.20)
    - Repeated character sequences (weight 0.15)
    - Average word length (weight 0.15)
    - Whitespace ratio (weight 0.10)

    Returns:
        QualityAssessment with composite score in [0.0, 1.0]
    """
    if not text or not text.strip():
        return QualityAssessment(score=0.0, flags=['empty_text'])

    words = text.split()
    flags: list[str] = []

    s1 = _dictionary_word_ratio(words)
    s2 = _character_entropy(text)
    s3 = _repeated_char_score(text)
    s4 = _avg_word_length_score(words)
    s5 = _whitespace_ratio_score(text)

    if s1 < 0.3:
        flags.append('low_dictionary_ratio')
    if s2 < 0.5:
        flags.append('abnormal_entropy')
    if s3 < 0.5:
        flags.append('repeated_chars')
    if s4 < 0.5:
        flags.append('abnormal_word_length')
    if s5 < 0.5:
        flags.append('abnormal_whitespace')

    score = 0.40 * s1 + 0.20 * s2 + 0.15 * s3 + 0.15 * s4 + 0.10 * s5

    return QualityAssessment(score=round(score, 3), flags=flags)
