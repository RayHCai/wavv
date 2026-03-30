import contextlib
import hashlib
import json
import random
import re
import time
import uuid as _uuid
from dataclasses import asdict, dataclass, field
from typing import Any, Never

import redis
import structlog
import tiktoken
import voyageai
import weaviate
from tenacity import (
    retry,
    retry_if_exception_type,
    stop_after_attempt,
    stop_after_delay,
    wait_exponential,
)
from weaviate.classes.config import ConsistencyLevel
from weaviate.exceptions import UnexpectedStatusCodeError

from app.core.config import settings
from app.services.business_logic import weaviate_schema as _ws
from app.services.business_logic.metadata_extractor import DocumentMetadata
from app.services.business_logic.patterns import (
    CHUNK_LEVEL_DOCUMENT,
    CHUNK_LEVEL_SECTION,
    CHUNK_LEVEL_TEXT,
    STRUCTURED_CONTENT_PATTERNS,
    STRUCTURED_SPLIT_PATTERN,
    extract_page_number,
    strip_boilerplate,
)
from app.services.weaviate_client import create_weaviate_client, ensure_tenant_active

logger = structlog.get_logger()

# Content classification thresholds
SHORT_LINE_MAX_CHARS = 80
NUMBER_RATIO_THRESHOLD = 0.3
LINE_PATTERN_MIN_COUNT = 3
SHORT_LINE_RATIO_THRESHOLD = 0.6
STRUCTURED_SIGNAL_MIN_COUNT = 2

# ---------------------------------------------------------------------------
# Haiku classification prompt for ambiguous content (signal_count == 1)
# ---------------------------------------------------------------------------
CLASSIFICATION_PROMPT = """\
Analyze this text from a tax/financial document. Classify it as either \
"structured" (form fields, line items, tables, numbered entries, fill-in boxes) or \
"narrative" (prose text, legal language, instructions, descriptions).

Text:
---
{text_block}
---

Return ONLY a JSON object:
{{"content_type": "structured" or "narrative", "confidence": 0.0-1.0}}"""

# ---------------------------------------------------------------------------
# Form relationship descriptions for synthetic chunk descriptions
# ---------------------------------------------------------------------------
_FORM_RELATIONSHIPS: dict[str, str] = {
    'Schedule K-1': 'Reports partner/shareholder allocations from partnership/S-corp returns',
    'Schedule A': 'Itemized deductions supporting Form 1040',
    'Schedule C': 'Business income and expenses for sole proprietors',
    'Schedule D': 'Capital gains and losses',
    'Schedule E': 'Supplemental income from rental, royalty, partnerships, S-corps',
    'Form W-2': 'Wage and tax statement from employer',
    'Form 1099': 'Income reported by third parties',
    'Form 1120': 'U.S. corporation income tax return',
    'Form 1120-S': 'U.S. S-corporation income tax return',
    'Form 1065': 'U.S. partnership return of income',
    'Form 1040': 'U.S. individual income tax return',
    'Form 990': 'Tax-exempt organization information return',
    'Form 7004': 'Application for automatic extension of time to file',
}


@dataclass
class DocumentChunk:
    """Represents a chunk of a document for embedding."""

    chunk_id: str
    document_id: str
    content: str
    parent_id: str | None
    chunk_level: int  # 0, 1, or 2
    section_header: str | None
    page_number: int | None
    is_table: bool
    embedding: list[float] | None = None
    doc_type: str = ''
    tax_year: int = 0
    entity_name: str = ''
    entity_id: str = ''
    resolved_entity_id: str = ''
    jurisdiction: str = ''
    doc_description: str = ''
    chunk_description: str = ''
    structured_data: str = ''
    original_filename: str = ''
    filer_code: str = ''
    binder_code: str = ''
    document_number: str = ''
    jurisdictions: list[str] = field(default_factory=list)
    supports_form_line: str = ''
    retrieval_description: str = ''
    content_type: str = ''  # 'structured', 'narrative', 'tabular_narrative'
    ocr_quality_score: float = 1.0
    is_amended: bool = False
    document_category: str = (
        ''  # 'tax_return', 'tax_workpaper', 'correspondence', 'general'
    )
    # P0: Filing period (from DocumentMetadata)
    filing_period_start: str = ''
    filing_period_end: str = ''
    # P6: Correspondence metadata (from CorrespondenceMetadata)
    correspondence_sender: str = ''
    correspondence_recipient: str = ''
    correspondence_date: str = ''
    correspondence_subject: str = ''
    notice_type: str = ''


def serialize_chunk(chunk: DocumentChunk) -> dict[str, Any]:
    """Serialize a DocumentChunk to a JSON-compatible dict.

    Needed because task_serializer='json' — dataclasses can't be passed
    between Celery tasks directly.

    Args:
        chunk: DocumentChunk to serialize

    Returns:
        JSON-serializable dictionary
    """
    return asdict(chunk)


def deserialize_chunk(data: dict[str, Any]) -> DocumentChunk:
    """Deserialize a dict back into a DocumentChunk.

    Args:
        data: Dictionary previously created by serialize_chunk()

    Returns:
        Reconstructed DocumentChunk
    """
    return DocumentChunk(
        chunk_id=data['chunk_id'],
        document_id=data['document_id'],
        content=data['content'],
        parent_id=data.get('parent_id'),
        chunk_level=data['chunk_level'],
        section_header=data.get('section_header'),
        page_number=data.get('page_number'),
        is_table=data.get('is_table', False),
        embedding=data.get('embedding'),
        doc_type=data.get('doc_type', ''),
        tax_year=data.get('tax_year', 0),
        entity_name=data.get('entity_name', ''),
        entity_id=data.get('entity_id', ''),
        resolved_entity_id=data.get('resolved_entity_id', ''),
        jurisdiction=data.get('jurisdiction', ''),
        doc_description=data.get('doc_description', ''),
        chunk_description=data.get('chunk_description', ''),
        structured_data=data.get('structured_data', ''),
        original_filename=data.get('original_filename', ''),
        filer_code=data.get('filer_code', ''),
        binder_code=data.get('binder_code', ''),
        document_number=data.get('document_number', ''),
        jurisdictions=data.get('jurisdictions', []),
        supports_form_line=data.get('supports_form_line', ''),
        retrieval_description=data.get('retrieval_description', ''),
        content_type=data.get('content_type', ''),
        ocr_quality_score=data.get('ocr_quality_score', 1.0),
        is_amended=data.get('is_amended', False),
        document_category=data.get('document_category', ''),
        filing_period_start=data.get('filing_period_start', ''),
        filing_period_end=data.get('filing_period_end', ''),
        correspondence_sender=data.get('correspondence_sender', ''),
        correspondence_recipient=data.get('correspondence_recipient', ''),
        correspondence_date=data.get('correspondence_date', ''),
        correspondence_subject=data.get('correspondence_subject', ''),
        notice_type=data.get('notice_type', ''),
    )


def chunk_to_properties(
    chunk: DocumentChunk,
    stored_content: str,
    searchable_content: str,
) -> dict[str, Any]:
    """Build the complete Weaviate properties dict for a DocumentChunk.

    This is the single canonical place where DocumentChunk fields are mapped to
    Weaviate property names. Every schema property is always present in the
    returned dict with a type-safe default (empty string / 0 / False / []) so
    Weaviate never receives None.

    Args:
        chunk: The DocumentChunk to serialize.
        stored_content: The text stored in the ``content`` field (may differ from
            ``chunk.content`` when ENABLE_SEPARATE_BM25_FIELD is off).
        searchable_content: The enriched text stored in ``content_searchable``.
    """
    return {
        # Core identity
        _ws.PROP_CHUNK_ID: chunk.chunk_id,
        _ws.PROP_DOCUMENT_ID: chunk.document_id,
        _ws.PROP_PARENT_ID: chunk.parent_id or '',
        _ws.PROP_CHUNK_LEVEL: chunk.chunk_level,
        # Content
        _ws.PROP_CONTENT: stored_content,
        _ws.PROP_CONTENT_SEARCHABLE: searchable_content,
        # Structure / quality
        _ws.PROP_SECTION_HEADER: chunk.section_header or '',
        _ws.PROP_PAGE_NUMBER: chunk.page_number or 0,
        _ws.PROP_IS_TABLE: chunk.is_table,
        _ws.PROP_CONTENT_TYPE: chunk.content_type or '',
        _ws.PROP_OCR_QUALITY_SCORE: chunk.ocr_quality_score,
        # Document-level metadata
        _ws.PROP_DOC_TYPE: chunk.doc_type or '',
        _ws.PROP_TAX_YEAR: chunk.tax_year or 0,
        _ws.PROP_FILING_PERIOD_START: chunk.filing_period_start or '',
        _ws.PROP_FILING_PERIOD_END: chunk.filing_period_end or '',
        _ws.PROP_IS_AMENDED: chunk.is_amended,
        _ws.PROP_DOCUMENT_CATEGORY: chunk.document_category or '',
        _ws.PROP_ORIGINAL_FILENAME: chunk.original_filename or '',
        # Entity fields
        _ws.PROP_ENTITY_NAME: chunk.entity_name or '',
        _ws.PROP_ENTITY_ID: chunk.entity_id or '',
        _ws.PROP_RESOLVED_ENTITY_ID: chunk.resolved_entity_id or '',
        _ws.PROP_FILER_CODE: chunk.filer_code or '',
        _ws.PROP_BINDER_CODE: chunk.binder_code or '',
        # Jurisdiction
        _ws.PROP_JURISDICTION: chunk.jurisdiction or '',
        _ws.PROP_JURISDICTIONS: chunk.jurisdictions or [],
        # Discovery / descriptions
        _ws.PROP_DOCUMENT_NUMBER: chunk.document_number or '',
        _ws.PROP_DOC_DESCRIPTION: chunk.doc_description or '',
        _ws.PROP_RETRIEVAL_DESCRIPTION: chunk.retrieval_description or '',
        _ws.PROP_CHUNK_DESCRIPTION: chunk.chunk_description or '',
        # P5: Structured KV extraction
        _ws.PROP_STRUCTURED_DATA: chunk.structured_data or '',
        _ws.PROP_SUPPORTS_FORM_LINE: chunk.supports_form_line or '',
        # P6: Correspondence metadata
        _ws.PROP_CORRESPONDENCE_SENDER: chunk.correspondence_sender or '',
        _ws.PROP_CORRESPONDENCE_RECIPIENT: chunk.correspondence_recipient or '',
        _ws.PROP_CORRESPONDENCE_DATE: chunk.correspondence_date or '',
        _ws.PROP_CORRESPONDENCE_SUBJECT: chunk.correspondence_subject or '',
        _ws.PROP_NOTICE_TYPE: chunk.notice_type or '',
    }


def _generate_deterministic_chunk_id(
    document_id: str,
    content: str,
    chunk_level: int,
    section_header: str | None = None,
) -> str:
    """Generate a deterministic chunk ID based on document content.

    The same document will always produce the same chunk IDs, enabling
    the resume flag to match newly-generated chunks against Weaviate.

    Args:
        document_id: Document identifier
        content: Chunk content text
        chunk_level: Chunk hierarchy level (0, 1, or 2)
        section_header: Optional section header

    Returns:
        Deterministic 32-character hex string
    """
    hash_input = f'{document_id}:{chunk_level}:{section_header or ""}:{content}'
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:32]


def count_tokens(text: str, encoding_name: str = 'cl100k_base') -> int:
    """Count the number of tokens in a text string.

    Args:
        text: The text to count tokens for
        encoding_name: The tokenizer encoding to use (default: cl100k_base)

    Returns:
        Number of tokens in the text
    """
    encoding = tiktoken.get_encoding(encoding_name)
    return len(encoding.encode(text))


def split_into_sentences(text: str) -> list[str]:
    """Split text into sentences using basic sentence boundary detection.

    Args:
        text: The text to split

    Returns:
        List of sentences
    """
    # Simple sentence boundary detection
    # Matches periods, question marks, or exclamation points followed by space/newline
    sentence_pattern = r'(?<=[.!?])\s+(?=[A-Z])'
    sentences = re.split(sentence_pattern, text)
    return [s.strip() for s in sentences if s.strip()]


def chunk_text_by_tokens(
    text: str,
    target_tokens: int = settings.CHUNK_TARGET_TOKENS,
    overlap_tokens: int = settings.CHUNK_OVERLAP_TOKENS,
) -> list[str]:
    """Chunk text into segments of approximately target_tokens with overlap.

    Never splits mid-sentence. If a sentence exceeds target_tokens, it becomes its own chunk.

    Args:
        text: The text to chunk
        target_tokens: Target number of tokens per chunk
        overlap_tokens: Number of tokens to overlap between chunks

    Returns:
        List of text chunks
    """
    sentences = split_into_sentences(text)
    if not sentences:
        return []

    chunks: list[str] = []
    current_chunk_sentences: list[str] = []
    current_chunk_tokens = 0

    for sentence in sentences:
        sentence_tokens = count_tokens(sentence)

        # If adding this sentence would exceed target, save current chunk and start new one
        if current_chunk_sentences and (
            current_chunk_tokens + sentence_tokens > target_tokens
        ):
            chunks.append(' '.join(current_chunk_sentences))

            # Create overlap by keeping last few sentences if they fit in overlap_tokens
            overlap_sentences: list[str] = []
            overlap_tokens_count = 0
            for prev_sentence in reversed(current_chunk_sentences):
                prev_tokens = count_tokens(prev_sentence)
                if overlap_tokens_count + prev_tokens <= overlap_tokens:
                    overlap_sentences.insert(0, prev_sentence)
                    overlap_tokens_count += prev_tokens
                else:
                    break

            current_chunk_sentences = overlap_sentences
            current_chunk_tokens = overlap_tokens_count

        # Add sentence to current chunk
        current_chunk_sentences.append(sentence)
        current_chunk_tokens += sentence_tokens

    # Add final chunk if any sentences remain
    if current_chunk_sentences:
        chunks.append(' '.join(current_chunk_sentences))

    return chunks


def _create_document_metadata_chunk(
    document_id: str, doc_title: str, doc_metadata: dict[str, Any]
) -> DocumentChunk:
    """Create level 0 document metadata chunk.

    Args:
        document_id: Document identifier
        doc_title: Document title
        doc_metadata: Document metadata

    Returns:
        Document metadata chunk
    """
    doc_metadata_content = json.dumps(
        {
            'title': doc_title,
            'metadata': doc_metadata,
        }
    )
    doc_chunk_id = _generate_deterministic_chunk_id(
        document_id, doc_metadata_content, CHUNK_LEVEL_DOCUMENT
    )

    return DocumentChunk(
        chunk_id=doc_chunk_id,
        document_id=document_id,
        content=doc_metadata_content,
        parent_id=None,
        chunk_level=CHUNK_LEVEL_DOCUMENT,
        section_header=None,
        page_number=None,
        is_table=False,
    )


def _detect_content_type(text: str) -> tuple[str, float]:
    """Detect whether text is structured form content or narrative.

    Uses a weighted composite score across five signals instead of
    binary voting. Returns a continuous score in [0.0, 1.0] where
    higher values indicate more structured content.

    Returns:
        Tuple of (content_type, score). Score >= threshold → 'structured'.
        The ambiguous zone (0.4 <= score < threshold) can trigger Haiku
        classification fallback if enabled.
    """
    if not text.strip():
        return 'narrative', 0.0

    words = text.split()
    if not words:
        return 'narrative', 0.0

    threshold = settings.CONTENT_CLASSIFICATION_THRESHOLD

    # Signal 1 (weight 0.35): Numeric word ratio, normalized by 0.3
    number_count = sum(
        1 for w in words if re.match(r'^[\d,$.\-%()]+$', w.strip('.,;:'))
    )
    number_ratio = number_count / len(words)
    s1 = min(number_ratio / 0.3, 1.0)

    # Signal 2 (weight 0.30): Structured pattern hits, normalized by 3
    structure_hits = sum(
        len(pattern.findall(text)) for pattern in STRUCTURED_CONTENT_PATTERNS
    )
    s2 = min(structure_hits / 3.0, 1.0)

    # Signal 3 (weight 0.15): Short line ratio, normalized by 0.6
    lines = text.split('\n')
    short_lines = sum(
        1 for line in lines if 0 < len(line.strip()) < SHORT_LINE_MAX_CHARS
    )
    short_line_ratio = short_lines / max(len(lines), 1)
    s3 = min(short_line_ratio / 0.6, 1.0)

    # Signal 4 (weight 0.10): Line length variance (forms have high variance)
    line_lengths = [len(line.strip()) for line in lines if line.strip()]
    if len(line_lengths) >= 2:
        import statistics

        variance = statistics.variance(line_lengths)
        # Normalize: variance > 1000 is high (typical for forms with short
        # labels next to long value fields)
        s4 = min(variance / 1000.0, 1.0)
    else:
        s4 = 0.0

    # Signal 5 (weight 0.10): Label:value pattern count
    # Matches lines like "Gross receipts:  $1,234" or "Line 1.  Total income"
    label_value_hits = len(
        re.findall(r'^[A-Z][A-Za-z\s]+[:.]?\s{2,}\S', text, re.MULTILINE)
    )
    s5 = min(label_value_hits / 3.0, 1.0)

    score = 0.35 * s1 + 0.30 * s2 + 0.15 * s3 + 0.10 * s4 + 0.10 * s5

    if score >= threshold:
        content_type = 'structured'
    elif (
        settings.ENABLE_TABULAR_NARRATIVE_CATEGORY
        and score >= settings.TABULAR_NARRATIVE_THRESHOLD
    ):
        content_type = 'tabular_narrative'
    else:
        content_type = 'narrative'

    return content_type, score


def _chunk_structured_content(
    text: str,
    target_tokens: int = settings.STRUCTURED_CHUNK_TARGET_TOKENS,
) -> list[str]:
    """Chunk structured form content by Part/Section/Line boundaries.

    Splitting strategy (generalized for federal, state, international):
    1. Try Part/Section/Item/Question/Box boundaries
    2. Try Schedule boundaries
    3. Try line-number boundaries
    4. Never split mid-line-item (keep label + value together)

    Args:
        text: Structured form text
        target_tokens: Target tokens per chunk (default: 768 for structured)

    Returns:
        List of text chunks
    """
    if not text.strip():
        return []

    # Try splitting at generalized Part/Section/Item/Question/Box boundaries
    sections = STRUCTURED_SPLIT_PATTERN.split(text)
    sections = [s.strip() for s in sections if s.strip()]

    # If no splits found, try schedule boundaries
    if len(sections) <= 1:
        schedule_pattern = re.compile(
            r'^(?=\s*(?:Schedule\s+[A-Z]|SCHEDULE\s+[A-Z]))',
            re.MULTILINE,
        )
        sections = schedule_pattern.split(text)
        sections = [s.strip() for s in sections if s.strip()]

    # If still no splits, fall back to line-number boundaries
    if len(sections) <= 1:
        sections = _split_at_line_numbers(text, target_tokens)

    # Check if any sections exceed target tokens and sub-split
    result: list[str] = []
    for section in sections:
        tokens = count_tokens(section)
        if tokens <= target_tokens:
            result.append(section)
        else:
            # Sub-split large sections at line-number boundaries
            sub_chunks = _split_at_line_numbers(section, target_tokens)
            result.extend(sub_chunks)

    return result if result else [text]


def _split_at_line_numbers(text: str, target_tokens: int) -> list[str]:
    """Split text at line-number boundaries (e.g., '1.', '2a.', '3.')."""
    # Pattern matches line numbers at the start of a line
    line_pattern = re.compile(r'^(?=\s*\d+[a-z]?[\.\)]\s)', re.MULTILINE)

    parts = line_pattern.split(text)
    parts = [p for p in parts if p.strip()]

    if len(parts) <= 1:
        # No line-number splits possible — fall back to token-based
        return chunk_text_by_tokens(text, target_tokens, overlap_tokens=0)

    # Merge consecutive parts until target tokens reached
    chunks: list[str] = []
    current: list[str] = []
    current_tokens = 0

    for part in parts:
        part_tokens = count_tokens(part)
        if current_tokens + part_tokens > target_tokens and current:
            chunks.append('\n'.join(current))
            current = [part]
            current_tokens = part_tokens
        else:
            current.append(part)
            current_tokens += part_tokens

    if current:
        chunks.append('\n'.join(current))

    return chunks


def _create_level_2_chunks(
    section_content: list[dict[str, Any]],
    document_id: str,
    section_chunk_id: str,
    current_section_header: str | None,
    _target_tokens: int,
    overlap_tokens: int,
) -> list[DocumentChunk]:
    """Create level 2 chunks from section content.

    Args:
        section_content: List of content items (text or tables)
        document_id: Document identifier
        section_chunk_id: Parent section chunk ID
        current_section_header: Section header text
        target_tokens: Target tokens per chunk
        overlap_tokens: Overlap tokens between chunks

    Returns:
        List of level 2 chunks
    """
    chunks: list[DocumentChunk] = []

    # Collect consecutive text runs and tables in order.
    # Tables flush any accumulated text, get their own chunk, then text
    # accumulation resumes.  This keeps table chunks isolated while
    # merging adjacent text items before token-based splitting.
    text_parts: list[str] = []
    text_page: int | None = None  # page of the first text item in the run

    def _flush_text() -> None:
        """Merge accumulated text items, classify per-paragraph, and chunk."""
        nonlocal text_parts, text_page
        if not text_parts:
            return

        merged = strip_boilerplate('\n'.join(text_parts))
        if not merged:
            text_parts = []
            text_page = None
            return

        # Per-paragraph classification: split on double-newline, classify
        # each paragraph, then group consecutive same-type paragraphs into
        # runs that get chunked together with the appropriate strategy.
        paragraphs = re.split(r'\n\s*\n', merged)
        paragraphs = [p.strip() for p in paragraphs if p.strip()]

        def _chunk_by_type(text: str, ctype: str) -> list[tuple[str, str]]:
            """Chunk text, returning (chunk_text, content_type) tuples."""
            if ctype == 'structured':
                chunks_out = _chunk_structured_content(
                    text,
                    settings.STRUCTURED_CHUNK_TARGET_TOKENS,
                )
            elif ctype == 'tabular_narrative':
                chunks_out = chunk_text_by_tokens(
                    text,
                    settings.TABULAR_NARRATIVE_CHUNK_TARGET_TOKENS,
                    overlap_tokens,
                )
            else:
                chunks_out = chunk_text_by_tokens(
                    text,
                    settings.NARRATIVE_CHUNK_TARGET_TOKENS,
                    overlap_tokens,
                )
            return [(c, ctype) for c in chunks_out]

        if len(paragraphs) <= 1:
            # Single block — classify and chunk directly
            content_type, _signals = _detect_content_type(merged)
            typed_chunks = _chunk_by_type(merged, content_type)
        else:
            # Classify each paragraph, group into same-type runs
            typed_chunks = []
            current_run: list[str] = []
            current_type: str | None = None

            for para in paragraphs:
                para_type, _signals = _detect_content_type(para)
                if para_type != current_type and current_run:
                    # Flush the run
                    run_text = '\n\n'.join(current_run)
                    typed_chunks.extend(_chunk_by_type(run_text, current_type))
                    current_run = []
                current_type = para_type
                current_run.append(para)

            # Flush final run
            if current_run and current_type:
                run_text = '\n\n'.join(current_run)
                typed_chunks.extend(_chunk_by_type(run_text, current_type))

        for text_chunk, chunk_ctype in typed_chunks:
            text_chunk_id = _generate_deterministic_chunk_id(
                document_id, text_chunk, CHUNK_LEVEL_TEXT, current_section_header
            )
            chunks.append(
                DocumentChunk(
                    chunk_id=text_chunk_id,
                    document_id=document_id,
                    content=text_chunk,
                    parent_id=section_chunk_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=current_section_header,
                    page_number=text_page,
                    is_table=False,
                    content_type=chunk_ctype,
                )
            )

        text_parts = []
        text_page = None

    for item in section_content:
        if item['type'] == 'table':
            # Flush any pending text before handling the table
            _flush_text()

            # Strip boilerplate and skip tables with empty/header-only content
            table_content = strip_boilerplate(item['content'] or '')
            if not table_content or not table_content.strip():
                logger.debug(
                    'skipping_empty_table_chunk',
                    section_header=current_section_header,
                    page_number=item.get('page_number'),
                )
                continue

            # Skip header-only Markdown tables (header + separator, no data rows).
            # These carry no retrievable information.
            table_lines = [ln for ln in table_content.split('\n') if ln.strip()]
            non_header_lines = [
                ln for ln in table_lines if not re.match(r'^[\s|:-]+$', ln)
            ]
            if len(non_header_lines) <= 1:
                logger.debug(
                    'skipping_header_only_table_chunk',
                    section_header=current_section_header,
                    page_number=item.get('page_number'),
                )
                continue

            # Prepend form context so tables carry their identity for retrieval
            context_parts: list[str] = []
            if current_section_header and current_section_header not in (
                'Introduction',
                'Document',
            ):
                context_parts.append(current_section_header)
            table_page = item.get('page_number')
            if table_page is not None:
                context_parts.append(f'Page {table_page}')
            if context_parts:
                table_content = f'{", ".join(context_parts)}\n\n{table_content}'

            # Tables are never split - each table is a single chunk
            table_chunk_id = _generate_deterministic_chunk_id(
                document_id, table_content, CHUNK_LEVEL_TEXT, current_section_header
            )
            chunks.append(
                DocumentChunk(
                    chunk_id=table_chunk_id,
                    document_id=document_id,
                    content=table_content,
                    parent_id=section_chunk_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=current_section_header,
                    page_number=item.get('page_number'),
                    is_table=True,
                    content_type='structured',
                )
            )
        elif item['type'] == 'text':
            content = item['content']
            # Entity boundary: each "Entity: [State]" block is a natural
            # semantic unit — keep it as its own chunk regardless of size.
            if content.lstrip().startswith('Entity:'):
                _flush_text()
                entity_content = strip_boilerplate(content)
                if entity_content:
                    entity_chunk_id = _generate_deterministic_chunk_id(
                        document_id,
                        entity_content,
                        CHUNK_LEVEL_TEXT,
                        current_section_header,
                    )
                    chunks.append(
                        DocumentChunk(
                            chunk_id=entity_chunk_id,
                            document_id=document_id,
                            content=entity_content,
                            parent_id=section_chunk_id,
                            chunk_level=CHUNK_LEVEL_TEXT,
                            section_header=current_section_header,
                            page_number=item.get('page_number'),
                            is_table=False,
                            content_type='structured',
                        )
                    )
            else:
                if not text_parts:
                    text_page = item.get('page_number')
                text_parts.append(content)

    # Flush remaining text after the loop
    _flush_text()

    return chunks


def _make_standalone_chunk(
    ref_chunk: DocumentChunk,
    content: str,
    page_number: int | None,
) -> DocumentChunk:
    """Create a standalone Level 2 text chunk from orphan content."""
    chunk_id = _generate_deterministic_chunk_id(
        ref_chunk.document_id, content, CHUNK_LEVEL_TEXT, ref_chunk.section_header
    )
    return DocumentChunk(
        chunk_id=chunk_id,
        document_id=ref_chunk.document_id,
        content=content,
        parent_id=ref_chunk.parent_id,
        chunk_level=CHUNK_LEVEL_TEXT,
        section_header=ref_chunk.section_header,
        page_number=page_number,
        is_table=False,
    )


def _merge_undersized_chunks(
    chunks: list[DocumentChunk],
    min_chars: int = settings.CHUNK_MIN_CHARS,
) -> list[DocumentChunk]:
    """Merge undersized Level 2 text chunks with adjacent content.

    Only merges Level 2 text chunks (not tables, not Level 0/1).
    Undersized fragments are prepended to the next normal-sized chunk,
    or appended to the previous one if no next chunk is available.

    Merge constraints (Phase 2.3):
    - Both chunks must have the same content_type
    - Both chunks must have the same parent_id (same section)
    If either fails, the pending fragment becomes a standalone chunk.

    Merging is skipped if the combined result would exceed the target
    chunk size, in which case the fragment is kept as a standalone chunk.
    Chunk IDs are regenerated after merging.
    """
    if not chunks:
        return chunks

    max_merged_chars = int(
        settings.STRUCTURED_CHUNK_TARGET_TOKENS * settings.CHARS_PER_TOKEN
    )
    result: list[DocumentChunk] = []
    pending_merge: str | None = None
    pending_page: int | None = None
    pending_content_type: str = ''
    pending_parent_id: str = ''

    def _can_merge(
        chunk_a_ctype: str, chunk_a_parent: str, chunk_b_ctype: str, chunk_b_parent: str
    ) -> bool:
        """Check if two chunks are compatible for merging."""
        return chunk_a_ctype == chunk_b_ctype and chunk_a_parent == chunk_b_parent

    def _flush_pending(target_chunk: DocumentChunk) -> None:
        """Try to append pending merge to target, or create standalone."""
        nonlocal pending_merge, pending_page, pending_content_type, pending_parent_id
        if not pending_merge:
            return

        if (
            target_chunk.chunk_level == CHUNK_LEVEL_TEXT
            and not target_chunk.is_table
            and _can_merge(
                pending_content_type,
                pending_parent_id,
                target_chunk.content_type,
                target_chunk.parent_id,
            )
        ):
            merged_content = f'{target_chunk.content}\n{pending_merge}'
            if len(merged_content) <= max_merged_chars:
                target_chunk.content = merged_content
                target_chunk.chunk_id = _generate_deterministic_chunk_id(
                    target_chunk.document_id,
                    merged_content,
                    target_chunk.chunk_level,
                    target_chunk.section_header,
                )
                pending_merge = None
                pending_page = None
                pending_content_type = ''
                pending_parent_id = ''
                return

        # Can't merge — create standalone
        result.append(_make_standalone_chunk(target_chunk, pending_merge, pending_page))
        pending_merge = None
        pending_page = None
        pending_content_type = ''
        pending_parent_id = ''

    for chunk in chunks:
        # Non-Level-2 or table chunks pass through unchanged
        if chunk.chunk_level != CHUNK_LEVEL_TEXT or chunk.is_table:
            if pending_merge and result:
                _flush_pending(result[-1])
            result.append(chunk)
            continue

        content = chunk.content.strip()

        if len(content) < min_chars:
            if pending_merge:
                # Only accumulate if compatible
                if _can_merge(
                    pending_content_type,
                    pending_parent_id,
                    chunk.content_type,
                    chunk.parent_id,
                ):
                    pending_merge += f'\n{content}'
                else:
                    # Incompatible — flush existing pending as standalone, start new
                    if result:
                        _flush_pending(result[-1])
                    elif pending_merge:
                        # No result yet — force standalone from a dummy
                        result.append(
                            _make_standalone_chunk(chunk, pending_merge, pending_page)
                        )
                        pending_merge = None
                        pending_page = None
                    pending_merge = content
                    pending_page = chunk.page_number
                    pending_content_type = chunk.content_type
                    pending_parent_id = chunk.parent_id
            else:
                pending_merge = content
                pending_page = chunk.page_number
                pending_content_type = chunk.content_type
                pending_parent_id = chunk.parent_id
            continue

        # Normal-sized chunk — prepend any pending text if compatible
        if pending_merge:
            if _can_merge(
                pending_content_type,
                pending_parent_id,
                chunk.content_type,
                chunk.parent_id,
            ):
                merged_content = f'{pending_merge}\n{content}'
                if len(merged_content) <= max_merged_chars:
                    chunk.content = merged_content
                    chunk.page_number = pending_page or chunk.page_number
                    chunk.chunk_id = _generate_deterministic_chunk_id(
                        chunk.document_id,
                        merged_content,
                        chunk.chunk_level,
                        chunk.section_header,
                    )
                else:
                    result.append(
                        _make_standalone_chunk(chunk, pending_merge, pending_page)
                    )
            else:
                # Incompatible — flush pending as standalone
                result.append(
                    _make_standalone_chunk(chunk, pending_merge, pending_page)
                )
            pending_merge = None
            pending_page = None
            pending_content_type = ''
            pending_parent_id = ''

        result.append(chunk)

    # Handle trailing pending merge
    if pending_merge and result:
        _flush_pending(result[-1])
    elif pending_merge:
        # Edge case: pending with no result — shouldn't happen, but safety net
        pass

    return result


def _process_main_text_fallback(
    main_text: str,
    document_id: str,
    doc_chunk_id: str,
    target_tokens: int,
    overlap_tokens: int,
) -> list[DocumentChunk]:
    """Process main_text as fallback when no sections are found.

    Args:
        main_text: Main text content
        document_id: Document identifier
        doc_chunk_id: Parent document chunk ID
        target_tokens: Target tokens per chunk
        overlap_tokens: Overlap tokens between chunks

    Returns:
        List of chunks for main text
    """
    chunks: list[DocumentChunk] = []

    # Create section chunk
    section_chunk_id = _generate_deterministic_chunk_id(
        document_id, main_text, CHUNK_LEVEL_SECTION, 'Document'
    )
    chunks.append(
        DocumentChunk(
            chunk_id=section_chunk_id,
            document_id=document_id,
            content=main_text,
            parent_id=doc_chunk_id,
            chunk_level=CHUNK_LEVEL_SECTION,
            section_header='Document',
            page_number=None,
            is_table=False,
        )
    )

    # Create level 2 chunks
    text_chunks = chunk_text_by_tokens(main_text, target_tokens, overlap_tokens)
    for text_chunk in text_chunks:
        text_chunk_id = _generate_deterministic_chunk_id(
            document_id, text_chunk, CHUNK_LEVEL_TEXT, 'Document'
        )
        chunks.append(
            DocumentChunk(
                chunk_id=text_chunk_id,
                document_id=document_id,
                content=text_chunk,
                parent_id=section_chunk_id,
                chunk_level=CHUNK_LEVEL_TEXT,
                section_header='Document',
                page_number=None,
                is_table=False,
            )
        )

    return chunks


_STOPWORDS: frozenset[str] = frozenset(
    {
        'the',
        'a',
        'an',
        'and',
        'or',
        'but',
        'in',
        'on',
        'at',
        'to',
        'for',
        'of',
        'with',
        'by',
        'from',
        'is',
        'are',
        'was',
        'were',
        'be',
        'been',
        'being',
        'have',
        'has',
        'had',
        'do',
        'does',
        'did',
        'will',
        'would',
        'could',
        'should',
        'may',
        'might',
        'shall',
        'can',
        'this',
        'that',
        'these',
        'those',
        'it',
        'its',
        'not',
        'no',
        'if',
        'as',
        'so',
        'than',
        'other',
        'which',
        'who',
        'whom',
        'what',
        'when',
        'where',
        'how',
        'all',
        'each',
        'every',
        'both',
        'few',
        'more',
        'most',
        'such',
        'only',
        'own',
        'same',
        'too',
        'very',
        'just',
        'because',
        'also',
        'see',
        'page',
        'line',
        'form',
        'enter',
        'check',
        'box',
        'below',
        'above',
        'total',
        'amount',
    }
)


def _extract_key_terms(text: str, max_terms: int = 3) -> list[str]:
    """Extract top key terms from chunk text via frequency-weighted scoring.

    No LLM call — uses simple word frequency with stopword filtering.
    Prefers multi-word terms that appear together.
    """
    if not text or not settings.ENABLE_CHUNK_KEY_TERMS:
        return []

    # Tokenize: keep alphanumeric + hyphens, lowercase
    words = re.findall(r'[a-zA-Z][\w-]{2,}', text.lower())
    if not words:
        return []

    # Count non-stopword term frequencies
    freq: dict[str, int] = {}
    for word in words:
        if word not in _STOPWORDS and len(word) > 2:
            freq[word] = freq.get(word, 0) + 1

    if not freq:
        return []

    # Sort by frequency descending, take top terms
    sorted_terms = sorted(freq.items(), key=lambda x: (-x[1], x[0]))
    return [term for term, _count in sorted_terms[:max_terms]]


def _build_chunk_description(
    metadata: DocumentMetadata | None,
    section_header: str | None,
    is_table: bool = False,  # noqa: ARG001
    chunk_content: str | None = None,
    content_type: str = '',
    page_number: int | None = None,
) -> str:
    """Build chunk description from LLM-generated retrieval description + chunk signals.

    Combines the document-level retrieval description with chunk-specific
    signals: section header, content type label, page number, and key terms.

    Args:
        metadata: Document metadata (may be None)
        section_header: Section header text
        is_table: Whether this is a table chunk
        chunk_content: Chunk text (used for key term extraction)
        content_type: Content classification ('structured', 'narrative', 'tabular_narrative')
        page_number: Page number of the chunk

    Returns:
        Description string, or empty string if no metadata available.
    """
    if metadata is None:
        return ''

    parts: list[str] = []

    retrieval_desc = getattr(metadata, 'retrieval_description', '')
    if retrieval_desc:
        parts.append(retrieval_desc)

    if section_header and section_header not in ('Introduction', 'Document'):
        parts.append(f'Section: {section_header}')

    # Chunk-specific signals (Phase 2.5)
    if content_type:
        label = content_type.replace('_', '-')
        parts.append(f'Content: {label}')

    if page_number is not None:
        parts.append(f'Page {page_number}')

    if chunk_content and settings.ENABLE_CHUNK_KEY_TERMS:
        key_terms = _extract_key_terms(chunk_content)
        if key_terms:
            parts.append(f'Terms: {", ".join(key_terms)}')

    return ' | '.join(parts) + '.' if parts else ''


def _build_excel_entity_description(
    entity_name: str,
    abbr: str,
    filer: str,
    binder: str,
    metadata: DocumentMetadata,
    filename: str,
) -> str:
    """Build an enriched description for an Excel per-entity vertical chunk.

    Uses resolved identity data (state, filer, binder) rather than relying
    solely on P0 metadata, which is often too sparse for multi-entity
    Excel workbooks.
    """
    doc_desc = metadata.doc_description or metadata.doc_type or 'Workpaper'
    parts: list[str] = [f'{doc_desc} — {entity_name}']
    if abbr:
        parts[-1] += f' ({abbr}) column'
    if filer:
        parts.append(f'Entity: {filer}')
    if binder:
        parts.append(f'Binder: {binder}')
    if metadata.tax_year:
        parts.append(f'Tax Year: {metadata.tax_year}')
    if filename:
        parts.append(f'Source file: {filename}')
    return ', '.join(parts) + '.'


_ENTITY_LINE_PATTERN = re.compile('^Entity:\\s+(.+?)\\s+[\u2014\u2013-]\\s+')


def _build_embeddable_text(content: str, description: str) -> str:
    """Combine description + content for embedding.

    The description is prepended to the content with a separator.
    The combined text is what gets embedded.

    Args:
        content: Raw chunk content
        description: Synthetic description from _build_chunk_description

    Returns:
        Combined text for embedding
    """
    if not description:
        return content
    return f'{description}\n\n{content}'


def _build_searchable_content(content: str, description: str) -> str:
    """Build enriched content for storage in Weaviate.

    When ENABLE_ENRICHED_CONTENT_STORAGE is True, prepends the chunk
    description to the raw content. This ensures BM25 keyword matching
    can find entity names, doc types, filenames, etc. that would
    otherwise only exist in the embedding vector.

    Args:
        content: Raw chunk content
        description: Synthetic description from _build_chunk_description

    Returns:
        Enriched content if feature enabled, otherwise raw content
    """
    if not settings.ENABLE_ENRICHED_CONTENT_STORAGE or not description:
        return content
    return f'{description}\n\n{content}'


def _process_form_segments(
    segments: list,
    document_id: str,
    parent_chunk_id: str,
    target_tokens: int,
    overlap_tokens: int,
    segment_metadata_list: list | None = None,
) -> list[DocumentChunk]:
    """Process form segments into Level 1 section and Level 2 text chunks.

    Args:
        segments: List of FormSegment objects
        document_id: Document identifier
        parent_chunk_id: Level 0 chunk ID
        target_tokens: Token target per chunk
        overlap_tokens: Token overlap between chunks
        segment_metadata_list: Optional per-segment metadata from Phase 1.5.
            When provided, segment-specific metadata (is_amended, document_category)
            is propagated to Level 1 and Level 2 chunks during creation.
    """
    chunks: list[DocumentChunk] = []
    for seg_idx, segment in enumerate(segments):
        if not segment.content_items:
            continue

        # Get per-segment metadata if available
        seg_meta = None
        if segment_metadata_list and seg_idx < len(segment_metadata_list):
            seg_meta = segment_metadata_list[seg_idx]

        section_text_parts = []
        for item in segment.content_items:
            if item['type'] == 'text':
                section_text_parts.append(item['content'])
            elif item['type'] == 'table':
                section_text_parts.append(f'[Table: {item["content"]}]')

        section_chunk_id = _generate_deterministic_chunk_id(
            document_id, segment.form_name, CHUNK_LEVEL_SECTION, segment.form_name
        )

        section_chunk = DocumentChunk(
            chunk_id=section_chunk_id,
            document_id=document_id,
            content='\n\n'.join(section_text_parts),
            parent_id=parent_chunk_id,
            chunk_level=CHUNK_LEVEL_SECTION,
            section_header=segment.form_name,
            page_number=segment.start_page,
            is_table=False,
        )

        # Apply per-segment metadata to section chunk
        if seg_meta is not None:
            section_chunk.is_amended = seg_meta.is_amended
            section_chunk.document_category = seg_meta.document_category

        chunks.append(section_chunk)

        level_2_chunks = _create_level_2_chunks(
            segment.content_items,
            document_id,
            section_chunk_id,
            segment.form_name,
            target_tokens,
            overlap_tokens,
        )

        # Propagate per-segment metadata to Level 2 chunks
        if seg_meta is not None:
            for chunk in level_2_chunks:
                chunk.is_amended = seg_meta.is_amended
                chunk.document_category = seg_meta.document_category

        chunks.extend(level_2_chunks)
    return chunks


def _propagate_metadata(
    chunks: list[DocumentChunk],
    metadata: DocumentMetadata,
) -> None:
    """Propagate extracted metadata and build synthetic descriptions for all chunks."""
    for chunk in chunks:
        chunk.doc_type = metadata.doc_type
        chunk.tax_year = metadata.tax_year
        chunk.entity_name = metadata.entity_name
        chunk.entity_id = getattr(metadata, 'resolved_entity_id', '')
        chunk.resolved_entity_id = getattr(metadata, 'resolved_entity_id', '')
        chunk.jurisdiction = metadata.jurisdiction
        chunk.doc_description = metadata.doc_description
        chunk.original_filename = metadata.original_filename
        chunk.filer_code = getattr(metadata, 'filer_code', '')
        chunk.binder_code = getattr(metadata, 'binder_code', '')
        chunk.document_number = getattr(metadata, 'document_number', '')
        chunk.retrieval_description = getattr(metadata, 'retrieval_description', '')
        chunk.filing_period_start = metadata.filing_period_start
        chunk.filing_period_end = metadata.filing_period_end
        chunk.is_amended = metadata.is_amended
        # Propagate document_category as fallback — segment metadata may have already
        # set a segment-specific value; only fill in if the chunk has none.
        if not chunk.document_category:
            chunk.document_category = getattr(metadata, 'document_category', '')
        chunk.chunk_description = _build_chunk_description(
            metadata,
            chunk.section_header,
            chunk.is_table,
            chunk_content=chunk.content
            if chunk.chunk_level == CHUNK_LEVEL_TEXT
            else None,
            content_type=chunk.content_type,
            page_number=chunk.page_number,
        )


def _apply_correspondence_metadata(
    chunks: list[DocumentChunk],
    corr_meta: Any,
) -> None:
    """Copy CorrespondenceMetadata fields onto every chunk in the list.

    Kept as a standalone helper (rather than inlined at the call site) so the
    correspondence fields are propagated in a single, auditable place — parallel
    to _propagate_metadata() for document-level metadata.

    Args:
        chunks: Chunks produced by chunk_correspondence().
        corr_meta: A CorrespondenceMetadata instance (typed as Any to avoid a
            circular import with correspondence_chunker).
    """
    for chunk in chunks:
        chunk.correspondence_sender = corr_meta.sender or ''
        chunk.correspondence_recipient = corr_meta.recipient or ''
        chunk.correspondence_date = corr_meta.date or ''
        chunk.correspondence_subject = corr_meta.subject or ''
        chunk.notice_type = corr_meta.notice_type or ''


def _resolve_table_jurisdiction(
    chunk: DocumentChunk,
    state_lookup: dict[str, dict[str, str]],
) -> None:
    """Set jurisdiction on a table chunk when its header covers exactly one state.

    Matches full state names, parenthesized abbreviations like "(CT)", and bare
    word-bounded abbreviations like "CT" that appear as column headers in Excel
    workpapers where cell content may be numbers only.
    """
    header_line = chunk.content.split('\n', 1)[0] if chunk.content else ''
    matched_states: set[str] = set()
    for state_name, ident in state_lookup.items():
        abbr = ident.get('abbr', '')
        if (
            state_name in header_line
            or (abbr and f'({abbr})' in header_line)
            or (abbr and re.search(rf'\b{re.escape(abbr)}\b', header_line))
        ):
            matched_states.add(state_name)
    if len(matched_states) == 1:
        chunk.jurisdiction = matched_states.pop()


def _enrich_entity_jurisdiction(chunks: list[DocumentChunk]) -> None:
    """Override jurisdiction on entity-labeled chunks from Docling output.

    For chunks whose content starts with 'Entity: StateName — ...', extracts
    the state name and sets it as the chunk's jurisdiction instead of the
    document-level value (typically 'multi-state').

    Only overrides when the extracted name is a recognized US state or
    territory.  Non-state entity labels (binder codes like 'C00021L1',
    aggregate labels like 'Combined Filers') are left with the document-
    level jurisdiction to avoid polluting the jurisdiction field.
    """
    from app.services.business_logic.jurisdiction_utils import US_STATES

    # Build a case-insensitive set of valid jurisdiction names (title-case
    # full names, e.g. "New York", "Rhode Island").
    _valid_jurisdictions: set[str] = {name.title() for name in US_STATES}

    for chunk in chunks:
        if chunk.chunk_level != CHUNK_LEVEL_TEXT or chunk.is_table:
            continue
        first_line = chunk.content.split('\n', 1)[0]
        m = _ENTITY_LINE_PATTERN.match(first_line)
        if m:
            candidate = m.group(1).strip()
            if candidate in _valid_jurisdictions:
                chunk.jurisdiction = candidate


def _enrich_excel_entity_chunks(
    chunks: list[DocumentChunk],
    metadata: DocumentMetadata,
    docling_json: dict[str, Any],
) -> None:
    """Enrich Excel per-entity chunks with state-specific jurisdiction and descriptions."""
    excel_identities = docling_json.get('metadata', {}).get('column_identities', {})
    if not excel_identities:
        return

    state_lookup: dict[str, dict[str, str]] = {}
    for sheet_idents in excel_identities.values():
        for col_ident in sheet_idents.values():
            name = col_ident.get('name', '')
            if name and name not in state_lookup:
                state_lookup[name] = col_ident

    doc_filename = metadata.original_filename

    for chunk in chunks:
        if chunk.chunk_level != CHUNK_LEVEL_TEXT:
            continue

        # Vertical per-entity chunks: match "Entity: StateName —" pattern
        first_line = chunk.content.split('\n', 1)[0]
        m = _ENTITY_LINE_PATTERN.match(first_line)
        if m:
            entity_full = m.group(1).strip()
            matched = False
            for state_name, ident in state_lookup.items():
                if state_name in entity_full:
                    chunk.jurisdiction = state_name
                    chunk.filer_code = ident.get('filer', '')
                    chunk.binder_code = ident.get('binder', '')
                    chunk.chunk_description = _build_excel_entity_description(
                        entity_name=state_name,
                        abbr=ident.get('abbr', ''),
                        filer=ident.get('filer', ''),
                        binder=ident.get('binder', ''),
                        metadata=metadata,
                        filename=doc_filename,
                    )
                    matched = True
                    break
            if not matched:
                # Entity label is not a state name (e.g. binder code
                # "C00021L1" or aggregate "Combined Filers").  Revert
                # to the document-level jurisdiction.
                chunk.jurisdiction = metadata.jurisdiction or 'multi-state'
            continue

        # Horizontal table chunks: set jurisdiction when column group covers
        # exactly one state (check header row for state names/abbreviations)
        if chunk.is_table and not chunk.jurisdiction:
            _resolve_table_jurisdiction(chunk, state_lookup)


def _populate_jurisdictions(chunks: list[DocumentChunk]) -> None:
    """Populate the jurisdictions array on all chunks.

    For multi-state documents: scans all chunk content for state references,
    then sets jurisdictions array on each chunk.
    For single-state documents: sets jurisdictions = [jurisdiction].
    For entity-specific chunks (already enriched with specific jurisdiction):
    sets jurisdictions = [that_state].

    Chunks in a multi-state document with no detected state content are left
    with jurisdictions = [] so they don't pollute every state's result set.
    They surface via parent context expansion when a sibling chunk matches.
    """
    from app.services.business_logic.jurisdiction_utils import detect_states_in_text

    if not chunks:
        return

    doc_jurisdiction = chunks[0].jurisdiction if chunks else ''

    is_multi_state = (
        not doc_jurisdiction
        or doc_jurisdiction.lower() == 'multi-state'
        or doc_jurisdiction.lower() == 'various'
    )

    logger.info(
        'populating_jurisdictions',
        total_chunks=len(chunks),
        is_multi_state=is_multi_state,
        doc_jurisdiction=doc_jurisdiction,
    )

    if is_multi_state:
        # Scan all Level 2 chunks for state mentions
        per_chunk_states: dict[str, set[str]] = {}

        for chunk in chunks:
            if chunk.chunk_level == CHUNK_LEVEL_TEXT:
                detected = detect_states_in_text(chunk.content)
                per_chunk_states[chunk.chunk_id] = detected

        # Collect all states detected across the entire document.
        # Table chunks in multi-state workpapers often contain columns for
        # many states but detect_states_in_text may miss them (e.g. when
        # state abbreviations appear only in column headers that were split
        # into a different chunk). For these table chunks, inherit the union
        # of all states found across sibling chunks so they are discoverable
        # when any individual state is queried.
        all_doc_states: set[str] = set()
        for states in per_chunk_states.values():
            all_doc_states |= states
        # Also include entity-specific jurisdictions
        for chunk in chunks:
            if chunk.jurisdiction and chunk.jurisdiction.lower() not in (
                'multi-state',
                'various',
                '',
            ):
                all_doc_states.add(chunk.jurisdiction)

        chunks_with_states = 0
        table_chunks_inherited = 0
        non_table_chunks_inherited = 0
        for chunk in chunks:
            if (
                chunk.jurisdiction
                and chunk.jurisdiction.lower() != 'multi-state'
                and chunk.jurisdiction.lower() != 'various'
            ):
                # Entity-specific chunk already has specific jurisdiction
                chunk.jurisdictions = [chunk.jurisdiction]
                chunks_with_states += 1
            elif per_chunk_states.get(chunk.chunk_id):
                chunk.jurisdictions = sorted(per_chunk_states[chunk.chunk_id])
                chunks_with_states += 1
            elif chunk.is_table and all_doc_states:
                # Table chunk with no per-chunk state detection: inherit all
                # states found in the document so the table is discoverable
                # for any individual state query.
                chunk.jurisdictions = sorted(all_doc_states)
                chunks_with_states += 1
                table_chunks_inherited += 1
            elif (
                settings.ENABLE_JURISDICTION_INHERITANCE
                and all_doc_states
                and len(all_doc_states) <= settings.JURISDICTION_INHERITANCE_MAX_STATES
            ):
                # Non-table chunk with no detected state content in a
                # document with a small number of detected states: inherit
                # all document-level states so the chunk is discoverable.
                chunk.jurisdictions = sorted(all_doc_states)
                chunks_with_states += 1
                non_table_chunks_inherited += 1
            # else: leave jurisdictions = [] — no state content detected
        logger.info(
            'jurisdictions_populated',
            chunks_with_states=chunks_with_states,
            table_chunks_inherited=table_chunks_inherited,
            non_table_chunks_inherited=non_table_chunks_inherited,
            all_doc_states=len(all_doc_states),
            total_chunks=len(chunks),
            inheritance_enabled=settings.ENABLE_JURISDICTION_INHERITANCE,
        )
    else:
        for chunk in chunks:
            if chunk.jurisdiction:
                chunk.jurisdictions = [chunk.jurisdiction]
            elif doc_jurisdiction:
                chunk.jurisdictions = [doc_jurisdiction]


async def chunk_docling_document(
    docling_json: dict[str, Any],
    document_id: str,
    target_tokens: int = settings.CHUNK_TARGET_TOKENS,
    overlap_tokens: int = settings.CHUNK_OVERLAP_TOKENS,
    metadata: DocumentMetadata | None = None,
    doc_category: str = 'tax_return',
) -> list[DocumentChunk]:
    """Chunk a Docling JSON document hierarchically.

    Creates a 3-level hierarchy:
    - Level 0: Document metadata (not embedded)
    - Level 1: Sections based on headings (embedded)
    - Level 2: Text chunks with token limits (primary retrieval units)

    Uses two-pass form detection (regex + Haiku) when enabled.
    Routes to specialized chunking based on doc_category.

    Args:
        docling_json: Docling JSON output from S3
        document_id: Unique document identifier
        target_tokens: Target tokens per chunk (default: 512)
        overlap_tokens: Overlap tokens between chunks (default: 50)
        metadata: Optional extracted document metadata to propagate to all chunks
        doc_category: Document type category for pipeline routing

    Returns:
        List of DocumentChunk objects ready for embedding
    """
    doc_title = docling_json.get('name', 'Untitled')
    if metadata is not None:
        # Prefer the real source filename over Docling's internal JSON name
        if metadata.original_filename:
            doc_title = metadata.original_filename
        doc_metadata = metadata.to_dict()
    else:
        doc_metadata = docling_json.get('metadata', {})

    # Level 0: Document metadata chunk (not embedded)
    doc_metadata_chunk = _create_document_metadata_chunk(
        document_id, doc_title, doc_metadata
    )
    chunks: list[DocumentChunk] = [doc_metadata_chunk]

    # P1: Split document by form/schedule boundaries, then create
    # Level 1 section chunks per segment.
    # Routing depends on doc_category.
    from app.services.business_logic.form_splitter import (
        split_document_by_forms,
        split_document_by_forms_enhanced,
        split_excel_by_sheets,
    )

    texts = docling_json.get('texts', [])
    tables = docling_json.get('tables', [])

    # Excel documents with sheet metadata should use sheet-based splitting
    # regardless of doc_category, since PDF-oriented form detection yields
    # a single "Introduction" segment for spreadsheet content.
    _has_sheet_names = bool(docling_json.get('metadata', {}).get('sheet_names'))

    # Correspondence: use dedicated chunker, skip form splitting entirely
    if doc_category == 'correspondence' and settings.ENABLE_CORRESPONDENCE_CHUNKER:
        from app.services.business_logic.correspondence_chunker import (
            chunk_correspondence,
        )

        corr_result = chunk_correspondence(
            texts,
            document_id,
            doc_metadata_chunk.chunk_id,
            target_tokens,
            overlap_tokens,
        )
        if corr_result:
            corr_chunks, corr_meta = corr_result
            _apply_correspondence_metadata(corr_chunks, corr_meta)
            chunks.extend(corr_chunks)
            # Skip form splitting and fallback paths for correspondence
            segments: list[Any] = []
        else:
            segments = []
        logger.info(
            'correspondence_chunker_applied',
            document_id=document_id,
            corr_chunks=len(corr_result[0]) if corr_result else 0,
        )
    elif doc_category in ('correspondence', 'unknown'):
        # Unknown or correspondence without chunker: skip form splitting,
        # fall through to narrative fallback path below
        segments = []
        logger.info(
            'skipping_form_splitting_for_category',
            doc_category=doc_category,
            document_id=document_id,
        )
    elif _has_sheet_names:
        # Excel workbooks: split by sheet so each sheet becomes its own
        # section with form_name="Sheet: <name>" instead of "Introduction".
        segments = split_excel_by_sheets(docling_json)
    elif doc_category == 'workpaper':
        # Workpapers: regex-only form splitting (no Haiku cost),
        # relaxed expectations (many workpapers lack form boundaries)
        segments = split_document_by_forms(texts, tables)
    # tax_return / spreadsheet_schedule: full two-pass detection
    elif settings.ENABLE_HAIKU_FORM_DETECTION:
        segments = await split_document_by_forms_enhanced(texts, tables)
    else:
        segments = split_document_by_forms(texts, tables)

    # Per-segment metadata extraction (Phase 1.5 Stage B)
    segment_metadata_list = None
    if (
        segments
        and metadata is not None
        and settings.ENABLE_PER_SEGMENT_METADATA
        and len(segments) > 1
    ):
        from app.services.business_logic.segment_metadata_extractor import (
            extract_segment_metadata_batch,
        )

        segment_metadata_list = await extract_segment_metadata_batch(
            segments,
            metadata,
        )

    chunks.extend(
        _process_form_segments(
            segments,
            document_id,
            doc_metadata_chunk.chunk_id,
            target_tokens,
            overlap_tokens,
            segment_metadata_list=segment_metadata_list,
        )
    )

    # If no sections were created, prefer texts array over main_text fallback
    if len(chunks) == 1:
        if texts:
            # Build a synthetic segment from the raw texts items so structured
            # type information (table vs text) and page numbers are preserved.
            from app.services.business_logic.form_splitter import FormSegment

            content_items = []
            for text_item in texts:
                text_content = text_item.get('text', '')
                text_type = text_item.get('type', 'text')
                prov_list = text_item.get('prov') or [{}]
                page_num = extract_page_number(prov_list)

                item_type = 'table' if text_type == 'table' else 'text'
                content_items.append(
                    {
                        'type': item_type,
                        'content': text_content,
                        'page_number': page_num,
                    }
                )

            fallback_segment = FormSegment(
                form_name='Document',
                content_items=content_items,
                start_page=(
                    content_items[0].get('page_number') if content_items else None
                ),
            )
            chunks.extend(
                _process_form_segments(
                    [fallback_segment],
                    document_id,
                    doc_metadata_chunk.chunk_id,
                    target_tokens,
                    overlap_tokens,
                )
            )
        else:
            # True fallback: no texts at all, use main_text
            main_text = docling_json.get('main_text', '')
            if main_text:
                chunks.extend(
                    _process_main_text_fallback(
                        main_text,
                        document_id,
                        doc_metadata_chunk.chunk_id,
                        target_tokens,
                        overlap_tokens,
                    )
                )

    # Merge undersized Level 2 text chunks with adjacent content
    chunks = _merge_undersized_chunks(chunks)

    # Deduplicate chunks with identical chunk_ids (can happen when
    # identical content appears in multiple places, e.g. repeated table
    # headers in spreadsheets).  Keep the first occurrence only.
    seen_ids: set[str] = set()
    deduped: list[DocumentChunk] = []
    for chunk in chunks:
        if chunk.chunk_id not in seen_ids:
            seen_ids.add(chunk.chunk_id)
            deduped.append(chunk)
    if len(deduped) < len(chunks):
        logger.info(
            'chunks_deduplicated',
            document_id=document_id,
            before=len(chunks),
            after=len(deduped),
        )
    chunks = deduped

    # OCR quality gate (Phase 3.1): score each Level 2 chunk
    if settings.ENABLE_OCR_QUALITY_GATE:
        from app.services.business_logic.ocr_quality import assess_chunk_quality

        low_quality_count = 0
        for chunk in chunks:
            if chunk.chunk_level == CHUNK_LEVEL_TEXT:
                assessment = assess_chunk_quality(chunk.content)
                chunk.ocr_quality_score = assessment.score
                if assessment.score < settings.OCR_QUALITY_THRESHOLD:
                    low_quality_count += 1
        if low_quality_count:
            logger.warning(
                'ocr_quality_low_chunks',
                document_id=document_id,
                low_quality_count=low_quality_count,
                threshold=settings.OCR_QUALITY_THRESHOLD,
            )

    # Propagate metadata, then override jurisdiction on entity-labeled chunks.
    # _enrich_entity_jurisdiction runs first (content-based extraction);
    # _enrich_excel_entity_chunks can refine further using column identities.
    # _populate_jurisdictions is tax-scoped only: contracts and correspondence
    # that mention states incidentally should not have jurisdictions populated,
    # since the field semantically means "tax jurisdictions covered."
    tax_doc_categories = frozenset({'tax_return', 'spreadsheet_schedule', 'workpaper'})
    if metadata is not None:
        _propagate_metadata(chunks, metadata)
        _enrich_entity_jurisdiction(chunks)
        _enrich_excel_entity_chunks(chunks, metadata, docling_json)
        if doc_category in tax_doc_categories:
            _populate_jurisdictions(chunks)

    logger.info(
        'document_chunked',
        document_id=document_id,
        total_chunks=len(chunks),
        level_0_chunks=len(
            [c for c in chunks if c.chunk_level == CHUNK_LEVEL_DOCUMENT]
        ),
        level_1_chunks=len([c for c in chunks if c.chunk_level == CHUNK_LEVEL_SECTION]),
        level_2_chunks=len([c for c in chunks if c.chunk_level == CHUNK_LEVEL_TEXT]),
        table_chunks=len([c for c in chunks if c.is_table]),
    )

    return chunks


@retry(
    wait=wait_exponential(multiplier=2, min=1, max=30),
    stop=(stop_after_attempt(4) | stop_after_delay(120)),
    retry=retry_if_exception_type(Exception),
    before_sleep=lambda rs: logger.warning(
        'voyage_embed_retrying',
        attempt=rs.attempt_number,
        wait=rs.next_action.sleep,
    ),
    reraise=True,
)
def _embed_with_retry(client: voyageai.Client, text: str):
    """Call VoyageAI embed with exponential backoff (1s → 2s → 4s …, max 30s)."""
    return client.embed(
        texts=[text],
        model=settings.VOYAGE_EMBEDDING_MODEL,
        input_type=settings.VOYAGE_EMBEDDING_INPUT_TYPE,
    )


async def embed_chunk(chunk: DocumentChunk) -> list[float]:
    """Embed a level 2 chunk using Voyage AI's voyage-finance-2 model.

    Args:
        chunk: DocumentChunk object to embed (should be level 2)

    Returns:
        Embedding vector as list of floats

    Raises:
        ValueError: If chunk is not level 2, has empty content, or API key is not configured
        Exception: If Voyage AI API call fails
    """
    # Validate chunk level
    if chunk.chunk_level != CHUNK_LEVEL_TEXT:
        msg = (
            f'Expected level 2 chunk, got level {chunk.chunk_level}. '
            f'Only level 2 (text) chunks should be embedded.'
        )
        raise ValueError(msg)

    # Validate chunk has non-empty content
    if not chunk.content or not chunk.content.strip():
        msg = f'Chunk {chunk.chunk_id} has empty content. Cannot embed empty strings.'
        raise ValueError(msg)

    # Check API key
    if not settings.VOYAGE_AI_API_KEY:
        msg = (
            'VOYAGE_AI_API_KEY not configured in settings. '
            'Please set the VOYAGE_AI_API_KEY environment variable.'
        )
        raise ValueError(msg)

    logger.info(
        'embedding_chunk',
        chunk_id=chunk.chunk_id,
        document_id=chunk.document_id,
        chunk_level=chunk.chunk_level,
        is_table=chunk.is_table,
        content_length=len(chunk.content),
    )

    try:
        # Initialize Voyage AI client with internal retries disabled —
        # we manage retries ourselves with exponential backoff below.
        client = voyageai.Client(
            api_key=settings.VOYAGE_AI_API_KEY,
            max_retries=0,
        )

        # P2: Prepend synthetic description to content for embedding
        # The description bridges vocabulary gap between form fields and queries
        embeddable_text = _build_embeddable_text(
            chunk.content, chunk.chunk_description or ''
        )

        # Generate embedding with exponential backoff retry.
        # Retries up to 4 times over max 120s, well within Celery's 270s soft limit.
        result = _embed_with_retry(client, embeddable_text)

        # Extract embedding vector from result
        embedding = result.embeddings[0]

        logger.info(
            'chunk_embedded_successfully',
            chunk_id=chunk.chunk_id,
            document_id=chunk.document_id,
            embedding_dimension=len(embedding),
        )

    except Exception as e:
        logger.exception(
            'embedding_failed',
            chunk_id=chunk.chunk_id,
            document_id=chunk.document_id,
            error=str(e),
        )
        raise
    else:
        return embedding


async def embed_chunks_batch(
    chunk_dicts: list[dict[str, Any]],
    organization_id: str,
) -> dict[str, Any]:
    """Embed and insert a batch of chunks into Weaviate.

    Deserializes chunk dicts, calls embed_chunk() for each level-2 chunk,
    then insert_chunks_to_vector_db() for the batch. This is the business
    logic that each batch sub-task calls.

    Args:
        chunk_dicts: List of serialized chunk dictionaries
        organization_id: Organization ID (used as tenant)

    Returns:
        Dictionary with batch results
    """
    chunks = [deserialize_chunk(d) for d in chunk_dicts]

    logger.info(
        'embedding_chunks_batch',
        batch_size=len(chunks),
        organization_id=organization_id,
    )

    # Embed each level-2 chunk and optionally extract structured KV data
    for chunk in chunks:
        if chunk.chunk_level == CHUNK_LEVEL_TEXT:
            embedding = await embed_chunk(chunk)
            chunk.embedding = embedding

            # P5: Extract structured KV data for structured form chunks
            if (
                not chunk.is_table
                and _detect_content_type(chunk.content)[0] == 'structured'
            ):
                from app.services.business_logic.kv_extractor import (
                    extract_structured_kv,
                )

                kv_data = await extract_structured_kv(
                    chunk.content,
                    doc_type=chunk.doc_type,
                    tax_year=chunk.tax_year,
                )
                if kv_data and kv_data.line_items:
                    chunk.structured_data = kv_data.to_json()

    # Insert the batch into Weaviate
    insertion_result = await insert_chunks_to_vector_db(
        chunks=chunks,
        organization_id=organization_id,
    )

    # Cross-reference form lines after insertion (non-fatal)
    try:
        await _cross_reference_form_lines(chunks, organization_id)
    except Exception as e:
        logger.warning('cross_reference_step_failed', error=str(e))

    return {
        'success': True,
        'embedded_count': len([c for c in chunks if c.embedding is not None]),
        'inserted_count': insertion_result.get('inserted_count', 0),
        'batch_size': len(chunks),
    }


def _parse_dollar_amount(value: str) -> float | None:
    """Parse a dollar string like '$1,234,567' or '(62,780)' into a float."""
    if not value:
        return None
    # Handle parenthesized negatives: (62,780) → -62780
    cleaned = value.strip()
    negative = cleaned.startswith('(') and cleaned.endswith(')')
    cleaned = re.sub(r'[,$\s()]', '', cleaned)
    if not cleaned or cleaned == '-':
        return None
    try:
        result = float(cleaned)
    except (ValueError, TypeError):
        return None
    else:
        return -result if negative else result


def _dollar_amounts_match(a: float, b: float) -> bool:
    """Check if two dollar amounts are within tiered tolerance.

    For small amounts (under ~$10,000): uses absolute minimum from config.
    For large amounts: uses percentage tolerance from config.
    """
    if a == 0 and b == 0:
        return True
    if a == 0 or b == 0:
        return False
    threshold = max(
        settings.CROSS_REF_ABSOLUTE_MIN,
        abs(a) * settings.CROSS_REF_DOLLAR_TOLERANCE,
    )
    return abs(a - b) <= threshold


def _update_supports_form_line(
    tenant_collection,
    chunk_id: str,
    form_line_ref: str,
) -> None:
    """Update a single chunk's supports_form_line in Weaviate."""
    try:
        filter_obj = weaviate.classes.query.Filter.by_property('chunk_id').equal(
            chunk_id
        )
        results = tenant_collection.query.fetch_objects(filters=filter_obj, limit=1)
        if results.objects:
            obj = results.objects[0]
            tenant_collection.data.update(
                uuid=obj.uuid,
                properties={'supports_form_line': form_line_ref},
            )
    except Exception as e:
        logger.warning(
            'update_supports_form_line_failed', chunk_id=chunk_id, error=str(e)
        )


def _aggregate_workpaper_totals(
    results,
) -> tuple[dict[str, float], dict[str, list[str]]]:
    """Aggregate dollar totals by document_id from Weaviate results, skipping returns."""
    doc_totals: dict[str, float] = {}
    doc_chunk_ids: dict[str, list[str]] = {}
    for obj in results.objects:
        wp_doc_type = obj.properties.get('doc_type', '')
        if re.match(r'Form\s+', wp_doc_type, re.IGNORECASE):
            continue  # Skip returns
        sd_json = obj.properties.get('structured_data', '')
        if not sd_json:
            continue
        doc_id = obj.properties.get('document_id', '')
        chunk_id = obj.properties.get('chunk_id', '')
        try:
            items = json.loads(sd_json)
            for item in items:
                val = _parse_dollar_amount(item.get('value', ''))
                if val is not None:
                    doc_totals[doc_id] = doc_totals.get(doc_id, 0) + val
            doc_chunk_ids.setdefault(doc_id, []).append(chunk_id)
        except json.JSONDecodeError:
            continue
    return doc_totals, doc_chunk_ids


def _cross_ref_return_to_workpapers(
    line_items: list,
    _chunks: list[DocumentChunk],
    tenant_collection,
    entity_name: str,
    jurisdiction: str,
    tax_year: int,
    doc_type: str,
) -> None:
    """Find workpapers whose totals match this return's 'Other' line items.

    Enhanced scoping (when ENABLE_ENHANCED_CROSS_REF):
    - Filters by entity_name + tax_year + jurisdiction
    - Uses configurable dollar tolerance
    """
    # Find "Other" line items with dollar values
    other_items = [
        item
        for item in line_items
        if 'other' in item.description.lower()
        and _parse_dollar_amount(item.value) is not None
    ]

    if not other_items:
        return

    # Query for chunks with structured_data — scoped by entity/year/jurisdiction
    filters = weaviate.classes.query.Filter.by_property('chunk_level').equal(
        CHUNK_LEVEL_TEXT
    ) & weaviate.classes.query.Filter.by_property('tax_year').equal(tax_year)
    if entity_name:
        filters = filters & weaviate.classes.query.Filter.by_property(
            'entity_name'
        ).like(f'*{entity_name}*')
    if (
        settings.ENABLE_ENHANCED_CROSS_REF
        and jurisdiction
        and jurisdiction.lower() not in ('multi-state', 'various', '')
    ):
        filters = filters & weaviate.classes.query.Filter.by_property(
            'jurisdiction'
        ).like(f'*{jurisdiction}*')

    results = tenant_collection.query.fetch_objects(
        filters=filters,
        limit=100,
        return_properties=['chunk_id', 'document_id', 'structured_data', 'doc_type'],
    )

    for other_item in other_items:
        target_amount = _parse_dollar_amount(other_item.value)
        if target_amount is None or target_amount == 0:
            continue

        doc_totals, doc_chunk_ids = _aggregate_workpaper_totals(results)

        for doc_id, total in doc_totals.items():
            if _dollar_amounts_match(total, target_amount):
                form_line_ref = f'{doc_type} {other_item.part} Line {other_item.line}'
                logger.info(
                    'cross_reference_match',
                    return_doc_type=doc_type,
                    workpaper_doc_id=doc_id,
                    amount=target_amount,
                    form_line=form_line_ref,
                )
                for cid in doc_chunk_ids.get(doc_id, []):
                    _update_supports_form_line(tenant_collection, cid, form_line_ref)


def _cross_ref_workpaper_to_returns(
    line_items: list,
    chunks: list[DocumentChunk],
    tenant_collection,
    entity_name: str,
    jurisdiction: str,
    tax_year: int,
) -> None:
    """Find returns whose 'Other' line items match this workpaper's total.

    Enhanced scoping (when ENABLE_ENHANCED_CROSS_REF):
    - Filters by entity_name + tax_year + jurisdiction
    - Uses configurable dollar tolerance
    """
    total = sum(_parse_dollar_amount(item.value) or 0 for item in line_items)
    if total == 0:
        return

    # Query for return chunks with structured_data — scoped
    filters = weaviate.classes.query.Filter.by_property('chunk_level').equal(
        CHUNK_LEVEL_TEXT
    ) & weaviate.classes.query.Filter.by_property('tax_year').equal(tax_year)
    if settings.ENABLE_ENHANCED_CROSS_REF:
        if entity_name:
            filters = filters & weaviate.classes.query.Filter.by_property(
                'entity_name'
            ).like(f'*{entity_name}*')
        if jurisdiction and jurisdiction.lower() not in ('multi-state', 'various', ''):
            filters = filters & weaviate.classes.query.Filter.by_property(
                'jurisdiction'
            ).like(f'*{jurisdiction}*')

    results = tenant_collection.query.fetch_objects(
        filters=filters,
        limit=100,
        return_properties=['chunk_id', 'document_id', 'structured_data', 'doc_type'],
    )

    for obj in results.objects:
        ret_doc_type = obj.properties.get('doc_type', '')
        if not re.match(r'Form\s+', ret_doc_type, re.IGNORECASE):
            continue
        sd_json = obj.properties.get('structured_data', '')
        if not sd_json:
            continue
        try:
            items = json.loads(sd_json)
            for item in items:
                if 'other' not in item.get('description', '').lower():
                    continue
                val = _parse_dollar_amount(item.get('value', ''))
                if val is not None and _dollar_amounts_match(val, total):
                    form_line_ref = (
                        f'{ret_doc_type} {item.get("part", "")} '
                        f'Line {item.get("line", "")}'
                    )
                    for chunk in chunks:
                        chunk.supports_form_line = form_line_ref
                    logger.info(
                        'workpaper_cross_referenced',
                        form_line=form_line_ref,
                        total=total,
                    )
                    return
        except json.JSONDecodeError:
            continue


async def _cross_reference_form_lines(
    chunks: list[DocumentChunk],
    organization_id: str,
) -> None:
    """Cross-reference workpapers with return line items by matching dollar amounts.

    For returns: find 'Other' line items, query for workpapers whose totals match.
    For workpapers: sum line items, query for returns with matching 'Other' amounts.

    Updates chunks' supports_form_line field in-place AND patches existing
    Weaviate objects when cross-references are found.
    """
    from app.services.business_logic.kv_extractor import StructuredData

    if not chunks:
        return

    doc_type = chunks[0].doc_type if chunks else ''
    entity_name = chunks[0].entity_name if chunks else ''
    jurisdiction = chunks[0].jurisdiction if chunks else ''
    tax_year = chunks[0].tax_year if chunks else 0

    if not doc_type or not tax_year:
        return

    # Collect line items from current document's structured data
    current_line_items = []
    for chunk in chunks:
        if chunk.structured_data:
            sd = StructuredData.from_json(chunk.structured_data)
            current_line_items.extend(sd.line_items)

    if not current_line_items:
        return

    # Determine if this is a return or workpaper
    is_return = bool(re.match(r'Form\s+', doc_type, re.IGNORECASE))

    client = create_weaviate_client()
    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
        existing_tenants = collection.tenants.get()
        if organization_id not in list(existing_tenants or []):
            return
        ensure_tenant_active(collection, organization_id)
        tenant_collection = collection.with_tenant(organization_id)

        if is_return:
            _cross_ref_return_to_workpapers(
                current_line_items,
                chunks,
                tenant_collection,
                entity_name,
                jurisdiction,
                tax_year,
                doc_type,
            )
        else:
            _cross_ref_workpaper_to_returns(
                current_line_items,
                chunks,
                tenant_collection,
                entity_name,
                jurisdiction,
                tax_year,
            )
    except Exception as e:
        logger.warning('cross_reference_failed', error=str(e), doc_type=doc_type)
    finally:
        client.close()


async def get_existing_chunk_ids_from_weaviate(
    document_id: str,
    organization_id: str,
) -> set[str]:
    """Query Weaviate for all chunk_id values belonging to a document.

    Uses paginated fetch_objects with a document_id filter.
    Returns empty set on error (safe fallback — everything gets re-embedded).

    Args:
        document_id: Document identifier
        organization_id: Organization ID (used as tenant)

    Returns:
        Set of chunk_id strings already stored in Weaviate
    """
    client = create_weaviate_client()

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Check if tenant exists
        existing_tenants = collection.tenants.get()
        tenant_names = list(existing_tenants) if existing_tenants else []

        if organization_id not in tenant_names:
            logger.info(
                'tenant_does_not_exist_no_existing_chunks',
                tenant_id=organization_id,
                document_id=document_id,
            )
            return set()

        ensure_tenant_active(collection, organization_id)
        tenant_collection = collection.with_tenant(organization_id)

        chunk_ids: set[str] = set()
        cursor = None

        while True:
            fetch_kwargs: dict[str, Any] = {
                'filters': weaviate.classes.query.Filter.by_property(
                    'document_id'
                ).equal(document_id),
                'limit': 100,
                'return_properties': ['chunk_id'],
            }
            if cursor is not None:
                fetch_kwargs['after'] = cursor

            response = tenant_collection.query.fetch_objects(**fetch_kwargs)

            if not response.objects:
                break

            for obj in response.objects:
                chunk_id = obj.properties.get('chunk_id')
                if chunk_id:
                    chunk_ids.add(chunk_id)
                cursor = obj.uuid

        logger.info(
            'existing_chunk_ids_retrieved',
            document_id=document_id,
            organization_id=organization_id,
            count=len(chunk_ids),
        )

    except Exception as e:
        logger.exception(
            'get_existing_chunk_ids_failed',
            document_id=document_id,
            organization_id=organization_id,
            error=str(e),
        )
        # Safe fallback — everything gets re-embedded
        return set()
    else:
        return chunk_ids
    finally:
        client.close()


async def delete_document_from_weaviate(
    document_id: str,
    organization_id: str,
) -> dict[str, Any]:
    """Delete all chunks for a document from Weaviate.

    Args:
        document_id: Document identifier
        organization_id: Organization ID (used as tenant)

    Returns:
        Dictionary with deletion results
    """
    logger.info(
        'deleting_document_from_weaviate',
        document_id=document_id,
        organization_id=organization_id,
    )

    client = create_weaviate_client()

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Check if tenant exists
        existing_tenants = collection.tenants.get()
        tenant_names = list(existing_tenants) if existing_tenants else []

        if organization_id not in tenant_names:
            logger.info(
                'tenant_does_not_exist_nothing_to_delete',
                tenant_id=organization_id,
                document_id=document_id,
            )
            return {
                'success': True,
                'deleted_count': 0,
                'message': 'Tenant does not exist',
            }

        # Get tenant-specific collection
        ensure_tenant_active(collection, organization_id)
        tenant_collection = collection.with_tenant(organization_id)

        # ConsistencyLevel.ONE: only 1/3 replicas must ACK — avoids
        # "cannot reach enough replicas" on Weaviate Cloud Shared/Flex.
        tenant_collection = tenant_collection.with_consistency_level(
            ConsistencyLevel.ONE
        )

        # Delete all chunks with this document_id
        result = tenant_collection.data.delete_many(
            where=weaviate.classes.query.Filter.by_property('document_id').equal(
                document_id
            )
        )

        deleted_count = result.successful if hasattr(result, 'successful') else 0

    except Exception as e:
        logger.exception(
            'document_deletion_from_weaviate_failed',
            document_id=document_id,
            organization_id=organization_id,
            error=str(e),
        )
        raise
    else:
        logger.info(
            'document_deleted_from_weaviate',
            document_id=document_id,
            organization_id=organization_id,
            deleted_count=deleted_count,
        )

        return {
            'success': True,
            'deleted_count': deleted_count,
            'message': f'Deleted {deleted_count} chunks',
        }
    finally:
        client.close()


# Namespace UUID for deterministic Weaviate object UUIDs derived from chunk_id.
# Using UUID5 ensures the same chunk_id always maps to the same Weaviate UUID,
# making batch inserts idempotent (safe to retry without creating duplicates).
_WEAVIATE_UUID_NAMESPACE = _uuid.UUID('b1f7c9a3-2d4e-5f68-9012-a3b4c5d6e7f8')


def _chunk_id_to_weaviate_uuid(chunk_id: str) -> str:
    """Convert a deterministic chunk_id to a deterministic UUID5 for Weaviate."""
    return str(_uuid.uuid5(_WEAVIATE_UUID_NAMESPACE, chunk_id))


def _warmup_shard(
    tenant_collection: Any,
    organization_id: str,
    max_attempts: int = 5,
) -> bool:
    """Force shard initialization with a lightweight read before batch inserts.

    After tenant creation / activation, the underlying shard may not be fully
    initialized.  A write hitting an un-initialized shard triggers the
    "bucket already registered" race.  Issuing a cheap read first forces the
    shard to come online synchronously, avoiding the race for the batch that
    follows.

    Returns True if the shard is ready, False if warmup exhausted all attempts.
    """
    for attempt in range(max_attempts):
        try:
            tenant_collection.query.fetch_objects(limit=1)
        except Exception as e:
            if attempt < max_attempts - 1:
                delay = min(2.0 * 2**attempt, 15.0)
                logger.warning(
                    'shard_warmup_retrying',
                    organization_id=organization_id,
                    attempt=attempt + 1,
                    delay=delay,
                    error=str(e),
                )
                time.sleep(delay)
            else:
                logger.warning(
                    'shard_warmup_exhausted',
                    organization_id=organization_id,
                    attempts=max_attempts,
                    error=str(e),
                )
                return False
        else:
            if attempt > 0:
                logger.info(
                    'shard_warmup_success',
                    organization_id=organization_id,
                    attempt=attempt + 1,
                )
            return True
    return False


def _acquire_shard_init_lock(
    organization_id: str,
) -> tuple[Any, Any]:
    """Acquire a short-lived Redis lock to serialize Weaviate shard initialization.

    Prevents the "bucket already registered" race when multiple workers insert
    chunks for the same tenant concurrently before the shard is initialized.

    Returns (lock, redis_client) on success, (None, None) on failure.
    Non-fatal: if Redis is unreachable, we fall back to the retry loop.
    """
    try:
        r = redis.from_url(settings.CELERY_BROKER_URL)
        lock = r.lock(
            f'weaviate_shard_init:{organization_id}',
            timeout=60,  # Auto-expire after 60s as safety net
        )
        acquired = lock.acquire(blocking=True, blocking_timeout=30)
        if not acquired:
            logger.warning(
                'shard_init_lock_timeout',
                organization_id=organization_id,
            )
            r.close()
            return None, None
    except Exception:
        logger.debug(
            'shard_init_lock_skipped',
            organization_id=organization_id,
        )
        return None, None
    else:
        return lock, r


def _release_shard_init_lock(lock: Any, r: Any) -> None:
    """Release shard init lock and close Redis connection."""
    if lock:
        with contextlib.suppress(Exception):
            lock.release()
    if r:
        with contextlib.suppress(Exception):
            r.close()


def _raise_batch_insert_error(
    failed_count: int,
    inserted_count: int,
    error_messages: set[str],
) -> Never:
    msg = (
        f'Weaviate batch insert failed for {failed_count}/{inserted_count} objects: '
        f'{next(iter(error_messages), "unknown error")}'
    )
    raise RuntimeError(msg)


async def insert_chunks_to_vector_db(
    chunks: list[DocumentChunk],
    organization_id: str,
) -> dict[str, Any]:
    """Insert document chunks into Weaviate vector database.

    All chunks are inserted regardless of whether they have embeddings.
    Chunks with embeddings will have their vector stored, while chunks
    without embeddings (level 0 and level 1) are stored for metadata/context.

    Args:
        chunks: List of DocumentChunk objects (with or without embeddings)
        organization_id: Organization ID (used as tenant)

    Returns:
        Dictionary with insertion results including:
        - inserted_count: Total number of chunks inserted
        - chunks_without_embedding: Number of chunks inserted without embeddings
        - total_chunks: Total number of chunks processed

    Raises:
        ValueError: If Weaviate URL is not configured
        Exception: If Weaviate operations fail
    """
    logger.info(
        'inserting_chunks_to_vector_db',
        total_chunks=len(chunks),
        organization_id=organization_id,
    )

    client = create_weaviate_client()

    try:
        # Get the collection
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Create tenant if it doesn't exist (idempotent — handles concurrent creation)
        tenant_is_new = False
        try:
            collection.tenants.create(tenants=[organization_id])
            tenant_is_new = True
            logger.info('tenant_created', tenant_id=organization_id)
        except UnexpectedStatusCodeError as e:
            if e.status_code == 422 and 'already' in str(e).lower():
                logger.info('tenant_already_exists', tenant_id=organization_id)
            else:
                raise

        # Ensure tenant is ACTIVE (Weaviate Cloud Flex auto-offloads idle tenants)
        ensure_tenant_active(collection, organization_id)

        # Get tenant-specific collection
        tenant_collection = collection.with_tenant(organization_id)

        # ConsistencyLevel.ONE: only 1/3 replicas must ACK — avoids
        # "cannot reach enough replicas" on Weaviate Cloud Shared/Flex.
        tenant_collection = tenant_collection.with_consistency_level(
            ConsistencyLevel.ONE
        )

        # Layer 1: Serialize shard initialization per tenant via short-lived
        # Redis lock.  Prevents the "bucket already registered" race when
        # multiple workers insert to the same tenant concurrently for the
        # first time.  Non-fatal: falls back to retry loop if Redis is down.
        shard_lock, shard_redis = _acquire_shard_init_lock(organization_id)

        try:
            # Layer 1.5: Force shard initialization with a lightweight read
            # before any batch writes.  This avoids the "bucket already
            # registered" race that occurs when a write triggers lazy shard
            # init concurrently with the batch context.
            shard_ready = _warmup_shard(tenant_collection, organization_id)

            if not shard_ready:
                # Shard is stuck in a corrupt "bucket already registered"
                # state (common after external tenant deletion leaves stale
                # LSM buckets).  Delete and recreate the tenant to force
                # Weaviate to rebuild the shard from scratch.  After 5
                # warmup attempts (~30s), any existing data is already
                # inaccessible — recovery is the only option.
                logger.warning(
                    'shard_stuck_recreating_tenant',
                    organization_id=organization_id,
                    tenant_was_new=tenant_is_new,
                )
                try:
                    collection.tenants.remove(tenants=[organization_id])
                    time.sleep(5)  # Pause for LSM bucket cleanup
                    collection.tenants.create(tenants=[organization_id])
                    ensure_tenant_active(collection, organization_id)
                    tenant_collection = collection.with_tenant(organization_id)
                    tenant_collection = tenant_collection.with_consistency_level(
                        ConsistencyLevel.ONE
                    )
                    # Try warmup again after recreation
                    if not _warmup_shard(tenant_collection, organization_id):
                        logger.error(
                            'shard_stuck_after_recreate',
                            organization_id=organization_id,
                        )
                    else:
                        logger.info(
                            'shard_recreate_success',
                            organization_id=organization_id,
                        )
                except Exception:
                    logger.exception(
                        'shard_recreate_failed',
                        organization_id=organization_id,
                    )

            # Layer 2: Retry loop for transient shard init failures.
            # Deterministic UUIDs (UUID5 from chunk_id) make inserts
            # idempotent, so on shard-race we safely retry ALL chunks.
            max_retries = 5

            for attempt in range(max_retries):
                with tenant_collection.batch.dynamic() as batch:
                    for chunk in chunks:
                        searchable_content = _build_searchable_content(
                            chunk.content, chunk.chunk_description or ''
                        )
                        # Phase 5: Separate BM25 vs embedding content fields.
                        # content = raw text (matches what the embedding vector
                        # represents)
                        # content_searchable = enriched text (for BM25 keyword
                        # matching)
                        if settings.ENABLE_SEPARATE_BM25_FIELD:
                            stored_content = chunk.content
                        else:
                            stored_content = searchable_content
                        properties = chunk_to_properties(
                            chunk, stored_content, searchable_content
                        )

                        # Deterministic UUID from chunk_id — makes retries
                        # idempotent (same chunk always gets the same UUID).
                        weaviate_uuid = _chunk_id_to_weaviate_uuid(chunk.chunk_id)

                        if chunk.embedding is not None:
                            obj_uuid = batch.add_object(
                                properties=properties,
                                vector={'default': chunk.embedding},
                                uuid=weaviate_uuid,
                            )
                        else:
                            obj_uuid = batch.add_object(
                                properties=properties,
                                uuid=weaviate_uuid,
                            )

                        if obj_uuid is None:
                            # add_object() should always return a UUID.
                            # If it doesn't, the chunk wasn't queued —
                            # fail loudly rather than silently losing data.
                            msg = f'batch.add_object returned None for chunk {chunk.chunk_id}'
                            raise RuntimeError(msg)

                # Weaviate batch context manager does NOT raise on insert
                # failures — it silently stores them in failed_objects.
                failed_objects = tenant_collection.batch.failed_objects
                failed_count = len(failed_objects) if failed_objects else 0

                if failed_count == 0:
                    break

                # Check if failures are from transient shard init race
                error_messages = (
                    {obj.message for obj in failed_objects[:5]}
                    if failed_objects
                    else set()
                )
                is_shard_race = any(
                    'bucket already registered' in (msg or '') for msg in error_messages
                )

                if is_shard_race and attempt < max_retries - 1:
                    # Deterministic UUIDs make inserts idempotent — safe
                    # to retry ALL chunks.  During a shard-race, objects
                    # reported as "successful" may not have been persisted,
                    # so we must re-send everything.
                    delay = min(2.0 * 2**attempt, 15.0) + random.uniform(0, 1.0)
                    logger.warning(
                        'weaviate_shard_init_race_retrying',
                        attempt=attempt + 1,
                        max_retries=max_retries,
                        failed_count=failed_count,
                        total_chunks=len(chunks),
                        delay=delay,
                        organization_id=organization_id,
                    )
                    time.sleep(delay)
                    continue

                # Non-transient failure or last attempt — raise
                logger.error(
                    'weaviate_batch_partial_failure',
                    failed_count=failed_count,
                    actual_inserted=len(chunks) - failed_count,
                    total_attempted=len(chunks),
                    error_samples=list(error_messages),
                    is_shard_race=is_shard_race,
                    organization_id=organization_id,
                )
                _raise_batch_insert_error(failed_count, len(chunks), error_messages)
        finally:
            _release_shard_init_lock(shard_lock, shard_redis)

        inserted_count = len(chunks)
        skipped_count = sum(1 for c in chunks if c.embedding is None)

        logger.info(
            'chunks_inserted_successfully',
            inserted_count=inserted_count,
            chunks_without_embedding=skipped_count,
            organization_id=organization_id,
        )

        return {
            'success': True,
            'inserted_count': inserted_count,
            'chunks_without_embedding': skipped_count,
            'total_chunks': len(chunks),
            'tenant_id': organization_id,
        }

    except Exception as e:
        logger.exception(
            'vector_db_insertion_failed',
            error=str(e),
            organization_id=organization_id,
        )
        raise
    finally:
        client.close()
