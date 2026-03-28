"""
Weaviate property name constants for the DocumentChunks collection.

These constants are the single source of truth for all Weaviate property name
strings used in application code. Every place that touches a Weaviate property
— insertion, filtering, return_properties — must use these constants rather than
bare string literals.

Adding a new property checklist:
  1. Add a PROP_* constant here
  2. Add the field (with a default) to DocumentChunk in document_embedder.py
  3. Add it to deserialize_chunk() in document_embedder.py
  4. Add it to chunk_to_properties() in document_embedder.py
  5. Add it to _desired_properties() in scripts/setup_weaviate.py
  6. If it comes from extraction, propagate it in _propagate_metadata() or
     _apply_correspondence_metadata() in document_embedder.py
  7. If it needs filtering, add it to _build_search_filters() in chat_processor.py
"""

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
PROP_CONTENT_SEARCHABLE = 'content_searchable'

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
