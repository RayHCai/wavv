"""Entity name normalization for consistent storage and retrieval.

Strips common legal suffixes (Corp, Corporation, Inc, LLC, etc.) and
normalizes whitespace so that "ABC Corporation", "ABC Corp.", and
"ABC Corp" all resolve to the same canonical form.

Used at both ingestion time (metadata extraction) and query time
(entity filter normalization).
"""

import re

# Legal suffixes to strip, ordered from most specific (longest) to least.
# Each entry is a regex fragment.  The final pattern matches an optional
# leading comma/whitespace, the suffix, and optional trailing punctuation.
_LEGAL_SUFFIX_FRAGMENTS: list[str] = [
    r'Limited\s+Liability\s+Company',
    r'Limited\s+Liability\s+Partnership',
    r'Limited\s+Partnership',
    r'Professional\s+Corporation',
    r'Incorporated',
    r'Corporation',
    r'L\.?L\.?C\.?',
    r'L\.?L\.?P\.?',
    r'L\.?P\.?',
    r'P\.?L\.?L\.?C\.?',
    r'P\.?L\.?C\.?',
    r'P\.?C\.?',
    r'Corp\.?',
    r'Inc\.?',
    r'Ltd\.?',
    r'LLC',
    r'LLP',
    r'LP',
    r'Co\.?',
]

# Build a single compiled pattern that matches any suffix at end-of-string,
# optionally preceded by a comma and/or whitespace.
_SUFFIX_ALTERNATION = '|'.join(_LEGAL_SUFFIX_FRAGMENTS)
_SUFFIX_PATTERN = re.compile(
    rf'[,]?\s*\b(?:{_SUFFIX_ALTERNATION})\s*$',
    re.IGNORECASE,
)


def normalize_entity_name(name: str) -> str:
    """Normalize an entity name for consistent storage and matching.

    - Strips trailing legal suffixes (Corp, Corporation, Inc, LLC, etc.)
    - Collapses internal multi-whitespace to single spaces
    - Strips leading/trailing whitespace and trailing commas

    The original casing is preserved.

    Args:
        name: Raw entity name from extraction or user query.

    Returns:
        Canonical form with suffixes removed.  Returns the input
        unchanged if it is empty or None-ish.
    """
    if not name or not name.strip():
        return name

    result = name

    # Strip legal suffixes (may need multiple passes for stacked suffixes
    # like "ABC Corp., LLC")
    max_passes = 3
    for _ in range(max_passes):
        stripped = _SUFFIX_PATTERN.sub('', result).strip().rstrip(',')
        if stripped == result:
            break
        result = stripped

    # Collapse internal multi-whitespace
    result = ' '.join(result.split())

    return result.strip()
