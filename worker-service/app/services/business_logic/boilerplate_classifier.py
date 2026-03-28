"""Statistical boilerplate classifier (Phase 3.2).

Generalizes boilerplate detection beyond vendor-specific regex patterns.
Uses statistical features (entropy, dictionary ratio, pattern density)
to classify individual lines as boilerplate or content.
"""

import math
import re
from collections import Counter

from app.core.config import settings


def _line_entropy(line: str) -> float:
    """Shannon entropy of characters in a line, normalized to [0, 1]."""
    if not line or len(line) < 3:
        return 0.0
    freq = Counter(line)
    total = len(line)
    entropy = -sum((c / total) * math.log2(c / total) for c in freq.values())
    # Max entropy for printable ASCII ~6.5 bits
    return min(entropy / 6.5, 1.0)


def _dictionary_ratio(words: list[str]) -> float:
    """Fraction of words that look like real English/domain words."""
    if not words:
        return 0.0
    # Quick check: word contains at least one vowel and is mostly alpha
    real_count = 0
    for w in words:
        lower = w.lower().strip('.,;:()[]{}')
        if not lower:
            continue
        is_alpha = lower.isalpha()
        has_vowel = bool(re.search(r'[aeiou]', lower))
        if is_alpha and has_vowel and len(lower) >= 2:
            real_count += 1
        elif re.match(r'^[\d,$.\-%()]+$', lower):
            # Numbers and currency are valid content
            real_count += 1
    return real_count / len(words)


def _pattern_density(line: str) -> float:
    """Density of boilerplate-indicative patterns per 100 chars."""
    if not line:
        return 0.0
    patterns = [
        r'[A-Z0-9]{8,}',  # Long alphanumeric codes (barcodes, IDs)
        r'\d{10,}',  # Very long numbers
        r'[a-f0-9]{32,}',  # Hex hashes
        r'v\d+\.\d+',  # Version stamps
        r'Page\s+\d+\s+of\s+\d+',  # Page references
        r'www\.\S+|https?://\S+',  # URLs
        r'©\s*\d{4}',  # Copyright
        r'Confidential',  # Confidentiality notices
        r'DRAFT',  # Draft stamps
        r'DO NOT FILE',  # Filing instructions
    ]
    hits = sum(1 for p in patterns if re.search(p, line, re.IGNORECASE))
    return hits / max(len(line) / 100.0, 1.0)


def classify_line_boilerplate(
    line: str,
    line_position: float = 0.5,
) -> tuple[bool, float]:
    """Classify a single line as boilerplate or content.

    Args:
        line: Text line to classify
        line_position: Position in document (0.0 = first, 1.0 = last).
            First/last lines are more likely boilerplate.

    Returns:
        Tuple of (is_boilerplate, confidence)
    """
    stripped = line.strip()
    if not stripped:
        return True, 1.0

    words = stripped.split()

    # Very short lines with no real words are likely boilerplate
    if len(stripped) < 5 and not any(w.isalpha() for w in words):
        return True, 0.9

    entropy = _line_entropy(stripped)
    dict_ratio = _dictionary_ratio(words)
    pattern_dens = _pattern_density(stripped)

    # Position bias: first/last 5% of lines more likely boilerplate
    position_bias = 0.0
    if line_position < 0.05 or line_position > 0.95:
        position_bias = 0.15
    elif line_position < 0.10 or line_position > 0.90:
        position_bias = 0.08

    # Composite score: higher = more likely boilerplate
    # Low dictionary ratio, low entropy, high pattern density → boilerplate
    boilerplate_score = (
        0.40 * (1.0 - dict_ratio)
        + 0.25 * pattern_dens
        + 0.20 * (1.0 - entropy)  # Very low entropy = repeated chars
        + 0.15 * position_bias
    )

    threshold = settings.BOILERPLATE_CONFIDENCE_THRESHOLD
    return boilerplate_score >= threshold, round(boilerplate_score, 3)


def strip_boilerplate_statistical(text: str) -> str:
    """Remove boilerplate lines using statistical classification.

    Processes text line-by-line, removing lines classified as boilerplate
    with confidence above the configured threshold.

    Args:
        text: Input text with potential boilerplate

    Returns:
        Cleaned text with boilerplate lines removed
    """
    if not text:
        return text

    lines = text.split('\n')
    total_lines = len(lines)
    if total_lines == 0:
        return text

    kept: list[str] = []
    for i, line in enumerate(lines):
        position = i / max(total_lines - 1, 1)
        is_bp, _confidence = classify_line_boilerplate(line, position)
        if not is_bp:
            kept.append(line)
        elif line.strip():
            # Keep empty-ish lines to preserve paragraph structure
            # but only if the surrounding lines are content
            pass

    result = '\n'.join(kept)
    # Collapse excessive blank lines
    result = re.sub(r'\n\s*\n\s*\n+', '\n\n', result)
    return result.strip()
