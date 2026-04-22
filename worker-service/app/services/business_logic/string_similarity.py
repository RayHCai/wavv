"""String similarity utilities for entity resolution pre-screening.

Uses stdlib only (difflib.SequenceMatcher) -- no external dependencies.
Reuses normalize_entity_name from entity_normalization for suffix stripping.
"""

import re
from difflib import SequenceMatcher

from app.services.business_logic.entity_normalization import normalize_entity_name

_WHITESPACE = re.compile(r'\s+')

_SKIP_WORDS = frozenset({'of', 'the', 'and', 'for', 'in', 'at', 'by'})


def normalize_for_comparison(name: str) -> str:
    """Normalize an entity name for similarity comparison.

    Strips legal suffixes (LLC, Inc, Corp, etc.), lowercases,
    and collapses whitespace.
    """
    if not name:
        return ''
    stripped = normalize_entity_name(name)
    return _WHITESPACE.sub(' ', stripped.lower()).strip()


def compute_similarity(a: str, b: str) -> float:
    """Compute normalized string similarity between two entity names.

    Uses difflib.SequenceMatcher on normalized forms (stripped of legal
    suffixes, lowercased). Returns 0.0-1.0.
    """
    norm_a = normalize_for_comparison(a)
    norm_b = normalize_for_comparison(b)

    if not norm_a or not norm_b:
        return 0.0

    if norm_a == norm_b:
        return 1.0

    return SequenceMatcher(None, norm_a, norm_b).ratio()


def is_acronym_match(short: str, long: str) -> bool:
    """Check if short is a plausible acronym of long.

    E.g., "SLS" matches "Stone Lake Stoners LLC" (first letters of
    significant words after suffix stripping).

    Args:
        short: The shorter string (potential acronym), 2-6 chars
        long: The longer string (potential expansion)

    Returns:
        True if short appears to be an acronym of long
    """
    short_clean = short.strip().upper()
    if not (2 <= len(short_clean) <= 6):
        return False

    long_norm = normalize_entity_name(long)
    words = long_norm.split()

    if len(words) < 2:
        return False

    # Build acronym from first letter of each word
    acronym = ''.join(w[0] for w in words if w).upper()
    if short_clean == acronym:
        return True

    # Also try without minor words (of, the, and, for, etc.)
    filtered_words = [w for w in words if w.lower() not in _SKIP_WORDS]
    if len(filtered_words) >= 2:
        filtered_acronym = ''.join(w[0] for w in filtered_words if w).upper()
        if short_clean == filtered_acronym:
            return True

    return False


def pre_score_candidate(
    document_alias: str,
    candidate_alias: str,
    alias_type: str,
) -> float:
    """Compute an algorithmic pre-score for a fuzzy match candidate.

    Combines:
    1. SequenceMatcher similarity on normalized names
    2. Acronym expansion check (boosts score if matched)

    Args:
        document_alias: The alias from the document being processed
        candidate_alias: The candidate alias from the database
        alias_type: Reference type ('full_name', 'abbreviation',
            'filer_code', 'ein')

    Returns:
        Score between 0.0 and 1.0
    """
    similarity = compute_similarity(document_alias, candidate_alias)

    # Acronym check: boost if short alias matches long alias as acronym
    if alias_type in ('abbreviation', 'filer_code'):
        if is_acronym_match(document_alias, candidate_alias):
            return max(similarity, 0.9)
        if is_acronym_match(candidate_alias, document_alias):
            return max(similarity, 0.9)

    if alias_type == 'full_name':
        if is_acronym_match(document_alias, candidate_alias):
            return max(similarity, 0.85)
        if is_acronym_match(candidate_alias, document_alias):
            return max(similarity, 0.85)

    return similarity
