"""Per-segment metadata extraction (Phase 1.5 Stage B).

After form splitting, each segment may represent a different form/schedule
with its own doc_type, jurisdiction, entity, etc. This module runs a focused
LLM extraction on each segment to capture segment-specific metadata deltas,
falling back to doc-level metadata for unresolved fields.
"""

import json

import structlog
import tiktoken

from app.core.config import settings
from app.services.business_logic.haiku_helpers import (
    call_haiku_batch,
    parse_json_response,
)
from app.services.business_logic.metadata_extractor import DocumentMetadata
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

SEGMENT_EXTRACTION_PROMPT = """\
You are extracting metadata for a single form/schedule segment within a larger \
document. The document-level metadata has already been extracted:

Document-level context:
- doc_type: {doc_type}
- entity_name: {entity_name}
- entity_id: {entity_id}
- tax_year: {tax_year}
- jurisdiction: {jurisdiction}
- document_category: {document_category}

Segment name: {segment_name}

Segment text:
---
{segment_text}
---

Extract ONLY the fields that differ from the document-level context above. \
If a field matches the document-level value, use an empty string (or 0 for \
tax_year) to indicate "same as document".

{{
  "doc_type": "The specific form/schedule number for THIS segment (e.g., 'Schedule A', 'Form 4562'). Empty string if same as document.",
  "entity_name": "Entity name if different from document-level. Empty string if same.",
  "entity_id": "EIN/SSN if different. Empty string if same.",
  "tax_year": 0,
  "jurisdiction": "Jurisdiction if different. Empty string if same.",
  "retrieval_description": "1-2 sentences describing what THIS specific segment contains for search retrieval. Always provide this — it should be segment-specific.",
  "is_amended": false,
  "document_category": "Category if different from document-level. Empty string if same."
}}

Return ONLY the JSON object, no other text."""


def _gather_segment_text(
    segment,
    max_tokens: int | None = None,
) -> str:
    """Extract text from a FormSegment, truncated to token budget."""
    if max_tokens is None:
        max_tokens = settings.SEGMENT_TEXT_SAMPLE_TOKENS

    parts: list[str] = []
    for item in segment.content_items:
        text = item.get('content', '')
        if text.strip():
            parts.append(text)

    raw = '\n\n'.join(parts)
    raw = strip_boilerplate(raw)

    if not raw:
        return ''

    encoding = tiktoken.get_encoding('cl100k_base')
    tokens = len(encoding.encode(raw))
    if tokens <= max_tokens:
        return raw

    # Truncate to budget
    words = raw.split()
    partial: list[str] = []
    used = 0
    for word in words:
        wt = len(encoding.encode(word + ' '))
        if used + wt > max_tokens:
            break
        partial.append(word)
        used += wt
    return ' '.join(partial)


def _build_segment_prompt(
    segment,
    doc_metadata: DocumentMetadata,
) -> str:
    """Build the per-segment extraction prompt."""
    segment_text = _gather_segment_text(segment)
    if not segment_text:
        return ''

    return SEGMENT_EXTRACTION_PROMPT.format(
        doc_type=doc_metadata.doc_type,
        entity_name=doc_metadata.entity_name,
        entity_id=doc_metadata.entity_id,
        tax_year=doc_metadata.tax_year,
        jurisdiction=doc_metadata.jurisdiction,
        document_category=doc_metadata.document_category,
        segment_name=segment.form_name,
        segment_text=segment_text,
    )


def _merge_segment_metadata(
    segment_data: dict,
    doc_metadata: DocumentMetadata,
) -> DocumentMetadata:
    """Merge segment-specific deltas with doc-level metadata.

    Fields returned as empty/0 by the segment prompt are filled from doc-level.
    """
    return DocumentMetadata(
        doc_type=segment_data.get('doc_type', '') or doc_metadata.doc_type,
        doc_description=doc_metadata.doc_description,
        entity_name=segment_data.get('entity_name', '') or doc_metadata.entity_name,
        entity_id=segment_data.get('entity_id', '') or doc_metadata.entity_id,
        tax_year=segment_data.get('tax_year', 0) or doc_metadata.tax_year,
        jurisdiction=segment_data.get('jurisdiction', '') or doc_metadata.jurisdiction,
        filing_period_start=doc_metadata.filing_period_start,
        filing_period_end=doc_metadata.filing_period_end,
        sheet_names=doc_metadata.sheet_names,
        sheet_purpose=doc_metadata.sheet_purpose,
        original_filename=doc_metadata.original_filename,
        document_number=doc_metadata.document_number,
        filer_code=doc_metadata.filer_code,
        binder_code=doc_metadata.binder_code,
        entity_references=doc_metadata.entity_references,
        resolved_entity_id=doc_metadata.resolved_entity_id,
        retrieval_description=(
            segment_data.get('retrieval_description', '')
            or doc_metadata.retrieval_description
        ),
        is_amended=segment_data.get('is_amended', False) or doc_metadata.is_amended,
        document_category=(
            segment_data.get('document_category', '') or doc_metadata.document_category
        ),
    )


async def extract_segment_metadata_batch(
    segments: list,
    doc_metadata: DocumentMetadata,
) -> list[DocumentMetadata | None]:
    """Extract per-segment metadata for a list of form segments.

    Uses batched Haiku calls with concurrency control. Returns a list
    aligned with the input segments — None for segments that failed or
    had no extractable text.

    Args:
        segments: List of FormSegment objects from form splitting
        doc_metadata: Document-level metadata from Stage A P0

    Returns:
        List of DocumentMetadata (one per segment, None on failure)
    """
    if not settings.ENABLE_PER_SEGMENT_METADATA:
        return [None] * len(segments)

    if not settings.ANTHROPIC_API_KEY:
        return [None] * len(segments)

    # Build prompts for each segment
    prompts: list[str] = []
    prompt_indices: list[int] = []  # Maps prompt position → segment index
    for i, segment in enumerate(segments):
        prompt = _build_segment_prompt(segment, doc_metadata)
        if prompt:
            prompts.append(prompt)
            prompt_indices.append(i)

    if not prompts:
        return [None] * len(segments)

    logger.info(
        'extracting_segment_metadata_batch',
        total_segments=len(segments),
        segments_with_text=len(prompts),
    )

    # Batch call with concurrency control
    responses = await call_haiku_batch(
        prompts,
        max_tokens=settings.SEGMENT_METADATA_MAX_TOKENS,
        model=settings.METADATA_EXTRACTION_MODEL,
        operation='segment_metadata_extraction',
        metadata={'segment_count': len(segments)},
    )

    # Parse responses and merge with doc-level metadata
    results: list[DocumentMetadata | None] = [None] * len(segments)
    for prompt_idx, response in enumerate(responses):
        segment_idx = prompt_indices[prompt_idx]
        if not response:
            continue
        try:
            data = parse_json_response(response)
            if isinstance(data, dict):
                results[segment_idx] = _merge_segment_metadata(data, doc_metadata)
        except (json.JSONDecodeError, ValueError):
            logger.warning(
                'segment_metadata_parse_failed',
                segment_idx=segment_idx,
                response_preview=response[:100],
            )

    extracted_count = sum(1 for r in results if r is not None)
    logger.info(
        'segment_metadata_extracted',
        total_segments=len(segments),
        extracted=extracted_count,
    )

    return results
