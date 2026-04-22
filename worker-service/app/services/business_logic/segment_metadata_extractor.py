"""Per-segment metadata extraction (Phase 1.5 Stage B).

After form splitting, each segment may represent a different form/schedule.
This module derives segment-specific metadata via:
- Algorithmic: doc_type (from form_name), is_amended (regex heuristic)
- LLM: retrieval_description (one Haiku call per segment, plain text)
- Inherited: all other fields from doc-level metadata
"""

import re

import structlog
import tiktoken

from app.core.config import settings
from app.services.business_logic.haiku_helpers import call_haiku_batch
from app.services.business_logic.metadata_extractor import DocumentMetadata
from app.services.business_logic.patterns import strip_boilerplate

logger = structlog.get_logger()

SEGMENT_RETRIEVAL_PROMPT = """\
You are writing a retrieval description for a single form/schedule segment \
within a larger document.

Document-level context:
- doc_type: {doc_type}
- entity_name: {entity_name}
- tax_year: {tax_year}
- jurisdiction: {jurisdiction}
- document_category: {document_category}

Segment name: {segment_name}

Segment text:
---
{segment_text}
---

Write 1-2 sentences describing what THIS specific segment contains for search \
retrieval. Include the form/schedule name, what data it covers, and any \
jurisdiction or entity-specific details that differ from the document level. \
Be specific and use domain-specific terms.

Return ONLY the description text, no JSON or formatting."""

_AMENDED_FORM_SUFFIX = re.compile(r'-?X$', re.IGNORECASE)

_AMENDED_KEYWORD = re.compile(r'\bamended\b', re.IGNORECASE)


def _detect_is_amended(segment) -> bool:
    """Detect if a segment is an amended form via regex heuristics.

    Checks:
    1. form_name ends with "X" suffix (e.g., "Form 1040-X", "1120X")
    2. "amended" keyword in form_name or first ~500 chars of content
    """
    form_name = segment.form_name or ''

    if _AMENDED_FORM_SUFFIX.search(form_name.strip()):
        return True

    if _AMENDED_KEYWORD.search(form_name):
        return True

    # Check first ~500 chars of content
    sample = ''
    for item in segment.content_items[:3]:
        sample += item.get('content', '') + ' '
        if len(sample) > 500:
            break

    return bool(_AMENDED_KEYWORD.search(sample[:500]))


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
    """Build the per-segment retrieval description prompt."""
    segment_text = _gather_segment_text(segment)
    if not segment_text:
        return ''

    return SEGMENT_RETRIEVAL_PROMPT.format(
        doc_type=doc_metadata.doc_type,
        entity_name=doc_metadata.entity_name,
        tax_year=doc_metadata.tax_year,
        jurisdiction=doc_metadata.jurisdiction,
        document_category=doc_metadata.document_category,
        segment_name=segment.form_name,
        segment_text=segment_text,
    )


def _build_segment_metadata(
    retrieval_description: str,
    form_name: str,
    is_amended: bool,
    doc_metadata: DocumentMetadata,
) -> DocumentMetadata:
    """Build segment-level metadata from algorithmic + LLM results.

    Uses form_name as segment doc_type, regex-detected is_amended,
    LLM-generated retrieval_description, and inherits everything else
    from doc-level metadata.
    """
    return DocumentMetadata(
        doc_type=form_name or doc_metadata.doc_type,
        doc_description=doc_metadata.doc_description,
        entity_name=doc_metadata.entity_name,
        entity_id=doc_metadata.entity_id,
        tax_year=doc_metadata.tax_year,
        jurisdiction=doc_metadata.jurisdiction,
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
            retrieval_description or doc_metadata.retrieval_description
        ),
        is_amended=is_amended or doc_metadata.is_amended,
        document_category=doc_metadata.document_category,
    )


async def extract_segment_metadata_batch(
    segments: list,
    doc_metadata: DocumentMetadata,
) -> list[DocumentMetadata | None]:
    """Extract per-segment metadata for a list of form segments.

    Algorithmic extraction: doc_type (from form_name), is_amended (regex).
    LLM extraction: retrieval_description (plain text, one Haiku call per
    segment with extractable text).
    Inherited from doc-level: document_category, all other fields.

    Returns a list aligned with input segments.
    """
    if not settings.ENABLE_PER_SEGMENT_METADATA:
        return [None] * len(segments)

    if not settings.ANTHROPIC_API_KEY:
        return [None] * len(segments)

    # --- Phase 1: Algorithmic extraction (no LLM) ---
    amended_flags: list[bool] = [_detect_is_amended(seg) for seg in segments]

    # --- Phase 2: LLM extraction for retrieval_description ---
    prompts: list[str] = []
    prompt_indices: list[int] = []
    for i, segment in enumerate(segments):
        prompt = _build_segment_prompt(segment, doc_metadata)
        if prompt:
            prompts.append(prompt)
            prompt_indices.append(i)

    retrieval_descriptions: list[str] = [''] * len(segments)

    if prompts:
        logger.info(
            'extracting_segment_metadata_batch',
            total_segments=len(segments),
            segments_with_text=len(prompts),
        )

        responses = await call_haiku_batch(
            prompts,
            max_tokens=settings.SEGMENT_METADATA_MAX_TOKENS,
            model=settings.METADATA_EXTRACTION_MODEL,
            operation='segment_metadata_extraction',
            metadata={'segment_count': len(segments)},
        )

        for prompt_idx, response in enumerate(responses):
            segment_idx = prompt_indices[prompt_idx]
            if response and response.strip():
                retrieval_descriptions[segment_idx] = response.strip()

    # --- Phase 3: Build DocumentMetadata per segment ---
    results: list[DocumentMetadata | None] = []
    for i, segment in enumerate(segments):
        results.append(
            _build_segment_metadata(
                retrieval_description=retrieval_descriptions[i],
                form_name=segment.form_name,
                is_amended=amended_flags[i],
                doc_metadata=doc_metadata,
            )
        )

    extracted_desc_count = sum(1 for d in retrieval_descriptions if d)
    logger.info(
        'segment_metadata_extracted',
        total_segments=len(segments),
        descriptions_extracted=extracted_desc_count,
        amended_detected=sum(amended_flags),
    )

    return results
