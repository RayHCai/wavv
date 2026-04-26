"""
Weaviate property name constants for the DocumentChunks collection.

These constants are the single source of truth for all Weaviate property name
strings used in application code. Every place that touches a Weaviate property
— insertion, filtering, return_properties, response unpacking — must use these
constants rather than bare string literals.

Adding a new property checklist:
  1. Add a PROP_* constant here
  2. Add the field (with a default) to DocumentChunk in document_embedder.py
  3. Add it to deserialize_chunk() in document_embedder.py
  4. Add it to chunk_to_properties() in document_embedder.py
  5. Add it to unpack_chunk_properties() below (with type-safe default)
  6. Add it to _desired_properties() in scripts/setup_weaviate.py
  7. If it comes from extraction, propagate it in _propagate_metadata() or
     _apply_correspondence_metadata() in document_embedder.py
  8. If it needs filtering, add it to _build_search_filters() in rag_retrieval.py

The startup self-check validate_schema_consistency() catches steps 4, 5, and 6
at boot time so missing wiring fails loudly instead of silently dropping data.
"""

from typing import Any

from app.core.config import settings

# ---------------------------------------------------------------------------
# Collection name constants — canonical names for each Weaviate collection.
# Use these instead of bare strings to catch typos at import time.
# ---------------------------------------------------------------------------
COLLECTION_TAX_DOCUMENTS = settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME
COLLECTION_TAX_LIBRARY = settings.WEAVIATE_TAX_RESEARCH_COLLECTION_NAME
COLLECTION_TAX_LAW = settings.WEAVIATE_TAX_LAW_COLLECTION_NAME

#: All supported collection names — used by setup_weaviate to create them all.
ALL_COLLECTIONS: frozenset[str] = frozenset(
    {COLLECTION_TAX_DOCUMENTS, COLLECTION_TAX_LIBRARY, COLLECTION_TAX_LAW}
)

# ---------------------------------------------------------------------------
# Core chunk identity
# ---------------------------------------------------------------------------
PROP_CHUNK_ID = 'chunk_id'
PROP_DOCUMENT_ID = 'document_id'
PROP_PARENT_ID = 'parent_id'
PROP_CHUNK_LEVEL = 'chunk_level'

# ---------------------------------------------------------------------------
# Content fields
# ---------------------------------------------------------------------------
PROP_CONTENT = 'content'
PROP_CONTENT_SEARCHABLE = 'content_bm25'

# ---------------------------------------------------------------------------
# Chunk structure / quality signals
# ---------------------------------------------------------------------------
PROP_SECTION_HEADER = 'section_header'
PROP_PAGE_NUMBER = 'page_number'
PROP_IS_TABLE = 'is_table'
PROP_CONTENT_TYPE = 'content_type'
PROP_OCR_QUALITY_SCORE = 'ocr_quality_score'

# ---------------------------------------------------------------------------
# Document-level metadata
# ---------------------------------------------------------------------------
PROP_DOC_TYPE = 'doc_type'
PROP_TAX_YEAR = 'tax_year'
PROP_FILING_PERIOD_START = 'filing_period_start'
PROP_FILING_PERIOD_END = 'filing_period_end'
PROP_IS_AMENDED = 'is_amended'
PROP_DOCUMENT_CATEGORY = 'document_category'
PROP_ORIGINAL_FILENAME = 'original_filename'

# ---------------------------------------------------------------------------
# Entity fields
# ---------------------------------------------------------------------------
PROP_ENTITY_NAME = 'entity_name'
PROP_ENTITY_ID = 'entity_id'
PROP_RESOLVED_ENTITY_ID = 'resolved_entity_id'
PROP_FILER_CODE = 'filer_code'
PROP_BINDER_CODE = 'binder_code'
# Fix 2.5: Indexed multi-value field for all entity IDs referenced in the document
# (primary + secondary entities), enabling filter queries like
# entity_id == X OR X IN referenced_entity_ids.
PROP_REFERENCED_ENTITY_IDS = 'referenced_entity_ids'

# ---------------------------------------------------------------------------
# Jurisdiction fields
# ---------------------------------------------------------------------------
PROP_JURISDICTION = 'jurisdiction'
PROP_JURISDICTIONS = 'jurisdictions'

# ---------------------------------------------------------------------------
# Document discovery / descriptions
# ---------------------------------------------------------------------------
PROP_DOCUMENT_NUMBER = 'document_number'
PROP_DOC_DESCRIPTION = 'doc_description'
PROP_RETRIEVAL_DESCRIPTION = 'retrieval_description'
PROP_CHUNK_DESCRIPTION = 'chunk_description'

# ---------------------------------------------------------------------------
# P5: Structured KV extraction
# ---------------------------------------------------------------------------
PROP_STRUCTURED_DATA = 'structured_data'
PROP_SUPPORTS_FORM_LINE = 'supports_form_line'

# ---------------------------------------------------------------------------
# P6: Correspondence metadata
# ---------------------------------------------------------------------------
PROP_CORRESPONDENCE_SENDER = 'correspondence_sender'
PROP_CORRESPONDENCE_RECIPIENT = 'correspondence_recipient'
PROP_CORRESPONDENCE_DATE = 'correspondence_date'
PROP_CORRESPONDENCE_SUBJECT = 'correspondence_subject'
PROP_NOTICE_TYPE = 'notice_type'


# ---------------------------------------------------------------------------
# Aggregate set of all PROP_* constants — used by validate_schema_consistency()
# and any helper that wants to iterate over the canonical property list.
#
# Built dynamically so adding a new PROP_* constant above is the only step
# needed to register it.
# ---------------------------------------------------------------------------
ALL_PROPERTIES: frozenset[str] = frozenset(
    v
    for k, v in dict(globals()).items()
    if k.startswith('PROP_') and isinstance(v, str)
)


# ---------------------------------------------------------------------------
# Type-safe defaults for every property.  Mirrors the defaults applied by
# chunk_to_properties() so unpack_chunk_properties() never returns None for a
# field.  Property → default value.
# ---------------------------------------------------------------------------
_PROPERTY_DEFAULTS: dict[str, Any] = {
    # Core identity
    PROP_CHUNK_ID: '',
    PROP_DOCUMENT_ID: '',
    PROP_PARENT_ID: '',
    PROP_CHUNK_LEVEL: 0,
    # Content
    PROP_CONTENT: '',
    PROP_CONTENT_SEARCHABLE: '',
    # Structure / quality
    PROP_SECTION_HEADER: '',
    PROP_PAGE_NUMBER: 0,
    PROP_IS_TABLE: False,
    PROP_CONTENT_TYPE: '',
    PROP_OCR_QUALITY_SCORE: 1.0,
    # Document-level metadata
    PROP_DOC_TYPE: '',
    PROP_TAX_YEAR: 0,
    PROP_FILING_PERIOD_START: '',
    PROP_FILING_PERIOD_END: '',
    PROP_IS_AMENDED: False,
    PROP_DOCUMENT_CATEGORY: '',
    PROP_ORIGINAL_FILENAME: '',
    # Entity fields
    PROP_ENTITY_NAME: '',
    PROP_ENTITY_ID: '',
    PROP_RESOLVED_ENTITY_ID: '',
    PROP_FILER_CODE: '',
    PROP_BINDER_CODE: '',
    PROP_REFERENCED_ENTITY_IDS: (),  # immutable default; callers treat as sequence
    # Jurisdiction
    PROP_JURISDICTION: '',
    PROP_JURISDICTIONS: (),  # immutable default; callers should treat as sequence
    # Discovery / descriptions
    PROP_DOCUMENT_NUMBER: '',
    PROP_DOC_DESCRIPTION: '',
    PROP_RETRIEVAL_DESCRIPTION: '',
    PROP_CHUNK_DESCRIPTION: '',
    # P5: Structured KV extraction
    PROP_STRUCTURED_DATA: '',
    PROP_SUPPORTS_FORM_LINE: '',
    # P6: Correspondence metadata
    PROP_CORRESPONDENCE_SENDER: '',
    PROP_CORRESPONDENCE_RECIPIENT: '',
    PROP_CORRESPONDENCE_DATE: '',
    PROP_CORRESPONDENCE_SUBJECT: '',
    PROP_NOTICE_TYPE: '',
}


def unpack_chunk_properties(obj: Any) -> dict[str, Any]:
    """Read a Weaviate response object into a dict keyed by PROP_* constants.

    This is the canonical READ-side counterpart to chunk_to_properties() in
    document_embedder.py.  Every schema property is always present in the
    returned dict with a type-safe default — callers never have to pass a
    fallback to ``.get()`` and never see ``None`` for an unset string field.

    Use it instead of ``obj.properties.get('foo', '')`` so property name typos
    fail at import time (undefined constant) rather than at runtime.

    Args:
        obj: A Weaviate response object whose ``properties`` attribute is a
            dict-like mapping of property name → value.

    Returns:
        Dict keyed by PROP_* constant strings, with defaults applied for any
        missing or ``None`` field.
    """
    raw = getattr(obj, 'properties', None) or {}
    out: dict[str, Any] = {}
    for prop, default in _PROPERTY_DEFAULTS.items():
        value = raw.get(prop)
        if value is None:
            # Convert immutable tuple default for jurisdictions back to a list
            # so callers don't accidentally mutate a shared default.
            out[prop] = list(default) if isinstance(default, tuple) else default
        else:
            out[prop] = value
    return out


def validate_schema_consistency() -> None:
    """Boot-time self-check that property wiring is in sync across the codebase.

    Verifies:
      1. Every PROP_* constant is present as a key in chunk_to_properties()
         output (write path).
      2. Every PROP_* constant is present as a key in unpack_chunk_properties()
         output (read path).
      3. Every PROP_* constant has a corresponding entry in
         scripts/setup_weaviate.py:_desired_properties() (Weaviate schema).
      4. There are no extra properties in chunk_to_properties() or
         _desired_properties() that aren't declared as PROP_* constants.

    Raises:
        RuntimeError: If any drift is detected.  The message lists every
        missing or extra property so the operator can fix it in one pass.
    """
    # Lazy imports to avoid circular dependencies — weaviate_schema is imported
    # by document_embedder, so we can't import it at module load time.
    from app.services.business_logic.document_embedder import (
        chunk_to_properties,
        deserialize_chunk,
    )
    from scripts.setup_weaviate import _desired_properties

    errors: list[str] = []

    # 1+2. Build a sample chunk and check both write and read mappings.
    sample = deserialize_chunk(
        {'chunk_id': 'x', 'document_id': 'y', 'content': '', 'chunk_level': 0}
    )
    write_keys = set(chunk_to_properties(sample, '', '').keys())
    read_keys = set(unpack_chunk_properties(type('O', (), {'properties': {}})()).keys())

    missing_in_write = ALL_PROPERTIES - write_keys
    extra_in_write = write_keys - ALL_PROPERTIES
    missing_in_read = ALL_PROPERTIES - read_keys
    extra_in_read = read_keys - ALL_PROPERTIES

    if missing_in_write:
        errors.append(
            f'chunk_to_properties() missing PROP_* keys: {sorted(missing_in_write)}'
        )
    if extra_in_write:
        errors.append(
            f'chunk_to_properties() has unknown keys (no PROP_* constant): '
            f'{sorted(extra_in_write)}'
        )
    if missing_in_read:
        errors.append(
            f'unpack_chunk_properties() missing PROP_* keys: {sorted(missing_in_read)}'
        )
    if extra_in_read:
        errors.append(
            f'unpack_chunk_properties() has unknown keys: {sorted(extra_in_read)}'
        )

    # 3+4. Check Weaviate schema definition.
    schema_keys = {p.name for p in _desired_properties()}
    missing_in_schema = ALL_PROPERTIES - schema_keys
    extra_in_schema = schema_keys - ALL_PROPERTIES

    if missing_in_schema:
        errors.append(
            f'scripts/setup_weaviate.py:_desired_properties() missing PROP_* keys: '
            f'{sorted(missing_in_schema)}'
        )
    if extra_in_schema:
        errors.append(
            f'scripts/setup_weaviate.py:_desired_properties() has unknown keys: '
            f'{sorted(extra_in_schema)}'
        )

    if errors:
        msg = (
            'Weaviate schema/code drift detected — fix the following before '
            'starting the worker:\n  - ' + '\n  - '.join(errors)
        )
        raise RuntimeError(msg)
