"""Shared text quality primitives used by ocr_quality and boilerplate_classifier."""

import math
from collections import Counter


def shannon_entropy(text: str) -> float:
    """Raw Shannon entropy of character distribution (bits per character).

    Returns 0.0 for empty/trivial strings. English text typically scores
    ~4.0-4.5 bits; OCR garbage is higher (~6+) or lower (~1-2).
    """
    if not text or len(text) < 3:
        return 0.0
    freq = Counter(text)
    total = len(text)
    return -sum((c / total) * math.log2(c / total) for c in freq.values())
