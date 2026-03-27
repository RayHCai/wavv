"""Shared US state/jurisdiction utilities for ingestion and query pipelines.

Provides comprehensive state name ↔ abbreviation mappings and text scanning
functions used by both document_embedder.py (ingestion) and chat_processor.py (query).
"""

import re

# All 50 US states + DC + US territories, lowercase full name → abbreviation
US_STATES: dict[str, str] = {
    'alabama': 'AL',
    'alaska': 'AK',
    'arizona': 'AZ',
    'arkansas': 'AR',
    'california': 'CA',
    'colorado': 'CO',
    'connecticut': 'CT',
    'delaware': 'DE',
    'district of columbia': 'DC',
    'florida': 'FL',
    'georgia': 'GA',
    'hawaii': 'HI',
    'idaho': 'ID',
    'illinois': 'IL',
    'indiana': 'IN',
    'iowa': 'IA',
    'kansas': 'KS',
    'kentucky': 'KY',
    'louisiana': 'LA',
    'maine': 'ME',
    'maryland': 'MD',
    'massachusetts': 'MA',
    'michigan': 'MI',
    'minnesota': 'MN',
    'mississippi': 'MS',
    'missouri': 'MO',
    'montana': 'MT',
    'nebraska': 'NE',
    'nevada': 'NV',
    'new hampshire': 'NH',
    'new jersey': 'NJ',
    'new mexico': 'NM',
    'new york': 'NY',
    'north carolina': 'NC',
    'north dakota': 'ND',
    'ohio': 'OH',
    'oklahoma': 'OK',
    'oregon': 'OR',
    'pennsylvania': 'PA',
    'rhode island': 'RI',
    'south carolina': 'SC',
    'south dakota': 'SD',
    'tennessee': 'TN',
    'texas': 'TX',
    'utah': 'UT',
    'vermont': 'VT',
    'virginia': 'VA',
    'washington': 'WA',
    'west virginia': 'WV',
    'wisconsin': 'WI',
    'wyoming': 'WY',
    # US Territories
    'puerto rico': 'PR',
    'virgin islands': 'VI',
    'guam': 'GU',
    'american samoa': 'AS',
    'northern mariana islands': 'MP',
}

# Abbreviation → title-case full name
ABBREV_TO_FULL: dict[str, str] = {
    abbr: name.title() for name, abbr in US_STATES.items()
}
ABBREV_TO_FULL['DC'] = 'District of Columbia'
ABBREV_TO_FULL['VI'] = 'Virgin Islands'
ABBREV_TO_FULL['MP'] = 'Northern Mariana Islands'
ABBREV_TO_FULL['AS'] = 'American Samoa'

# All valid two-letter abbreviations
US_STATE_ABBREVS: set[str] = set(US_STATES.values())

# Compiled regex: match any 2-letter state abbreviation (case-sensitive, word-bounded)
# Uses parenthesized abbreviation pattern like "(CT)" as well as standalone
_ABBREV_ALTS = '|'.join(sorted(US_STATE_ABBREVS, key=len, reverse=True))
_STATE_ABBREV_PATTERN = re.compile(rf'(?:\(({_ABBREV_ALTS})\)|\b({_ABBREV_ALTS})\b)')

# Compiled regex: match any full state name (case-insensitive, word-bounded)
# Sort by length descending so "New Hampshire" matches before "New"
_full_names = sorted(US_STATES.keys(), key=len, reverse=True)
_NAME_ALTS = '|'.join(re.escape(n) for n in _full_names)
_STATE_NAME_PATTERN = re.compile(rf'\b({_NAME_ALTS})\b', re.IGNORECASE)


_SPECIAL_TITLE_CASES: dict[str, str] = {
    'district of columbia': 'District of Columbia',
    'northern mariana islands': 'Northern Mariana Islands',
    'american samoa': 'American Samoa',
    'virgin islands': 'Virgin Islands',
    'puerto rico': 'Puerto Rico',
}


def detect_states_in_text(text: str) -> set[str]:
    """Scan text for US state names and abbreviations.

    Returns a set of title-case full state names (e.g., {'Connecticut', 'New York'}).
    Handles both full names ("Connecticut") and abbreviations ("CT", "(CT)").
    """
    if not text:
        return set()

    found: set[str] = set()

    # Match full state names (case-insensitive)
    for m in _STATE_NAME_PATTERN.finditer(text):
        found.add(m.group(1).lower())

    # Match abbreviations — both "(CT)" and standalone "CT"
    for m in _STATE_ABBREV_PATTERN.finditer(text):
        abbr = m.group(1) or m.group(2)
        full = ABBREV_TO_FULL.get(abbr)
        if full:
            found.add(full.lower())

    # Return title-cased (with special handling for multi-word names)
    return {_SPECIAL_TITLE_CASES.get(name, name.title()) for name in found}


def extract_jurisdiction_from_query(query: str) -> str | None:
    """Extract a single US state jurisdiction from a query string.

    Returns the 2-letter abbreviation (e.g., 'CT') or 'Federal', or None.
    Checks abbreviations first (more specific), then full names.
    """
    if not query:
        return None

    # Check for "federal" keyword
    if re.search(r'\bfederal\b', query, re.IGNORECASE):
        return 'Federal'

    # Check for abbreviations first (more precise in query context)
    for m in _STATE_ABBREV_PATTERN.finditer(query):
        abbr = m.group(1) or m.group(2)
        if abbr in US_STATE_ABBREVS:
            return abbr

    # Check for full state names
    m = _STATE_NAME_PATTERN.search(query)
    if m:
        name_lower = m.group(1).lower()
        return US_STATES.get(name_lower)

    return None
