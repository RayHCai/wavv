import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any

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

from app.core.config import settings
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
from app.services.weaviate_client import create_weaviate_client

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


def serialize_chunk(chunk: DocumentChunk) -> dict[str, Any]:
    """Serialize a DocumentChunk to a JSON-compatible dict.

    Needed because task_serializer='json' — dataclasses can't be passed
    between Celery tasks directly.

    Args:
        chunk: DocumentChunk to serialize

    Returns:
        JSON-serializable dictionary
    """
    return {
        'chunk_id': chunk.chunk_id,
        'document_id': chunk.document_id,
        'content': chunk.content,
        'parent_id': chunk.parent_id,
        'chunk_level': chunk.chunk_level,
        'section_header': chunk.section_header,
        'page_number': chunk.page_number,
        'is_table': chunk.is_table,
        'embedding': chunk.embedding,
        'doc_type': chunk.doc_type,
        'tax_year': chunk.tax_year,
        'entity_name': chunk.entity_name,
        'entity_id': chunk.entity_id,
        'jurisdiction': chunk.jurisdiction,
        'doc_description': chunk.doc_description,
        'chunk_description': chunk.chunk_description,
        'structured_data': chunk.structured_data,
        'original_filename': chunk.original_filename,
        'filer_code': chunk.filer_code,
        'binder_code': chunk.binder_code,
        'document_number': chunk.document_number,
        'jurisdictions': chunk.jurisdictions,
        'supports_form_line': chunk.supports_form_line,
    }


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
    )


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


def _detect_content_type(text: str) -> tuple[str, int]:
    """Detect whether text is structured form content or narrative.

    Uses generalized STRUCTURED_CONTENT_PATTERNS (federal, state,
    international) instead of hardcoded federal-only patterns.

    Returns:
        Tuple of (content_type, signal_count) where signal_count is
        the number of heuristic signals that fired.  The caller can
        use signal_count == 1 to decide whether to fall back to Haiku.
    """
    if not text.strip():
        return 'narrative', 0

    words = text.split()
    if not words:
        return 'narrative', 0

    # Signal 1: High numeric word ratio
    number_count = sum(
        1 for w in words if re.match(r'^[\d,$.\-%()]+$', w.strip('.,;:'))
    )
    number_ratio = number_count / len(words)

    # Signal 2: Structured content patterns (generalized)
    # Count total matches across all pattern types
    structure_hits = sum(
        len(pattern.findall(text)) for pattern in STRUCTURED_CONTENT_PATTERNS
    )

    # Signal 3: Short lines (typical of forms)
    lines = text.split('\n')
    short_lines = sum(
        1 for line in lines if 0 < len(line.strip()) < SHORT_LINE_MAX_CHARS
    )
    short_line_ratio = short_lines / max(len(lines), 1)

    # Vote
    structured_signals = 0
    if number_ratio > NUMBER_RATIO_THRESHOLD:
        structured_signals += 1
    if structure_hits >= LINE_PATTERN_MIN_COUNT:
        structured_signals += 1
    if short_line_ratio > SHORT_LINE_RATIO_THRESHOLD:
        structured_signals += 1

    content_type = (
        'structured'
        if structured_signals >= STRUCTURED_SIGNAL_MIN_COUNT
        else 'narrative'
    )
    return content_type, structured_signals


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


def _create_level_2_chunks(  # noqa: PLR0915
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

    def _flush_text() -> None:  # noqa: PLR0912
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

        if len(paragraphs) <= 1:
            # Single block — classify and chunk directly
            content_type, _signals = _detect_content_type(merged)
            if content_type == 'structured':
                text_chunks = _chunk_structured_content(
                    merged, settings.STRUCTURED_CHUNK_TARGET_TOKENS
                )
            else:
                text_chunks = chunk_text_by_tokens(
                    merged, settings.NARRATIVE_CHUNK_TARGET_TOKENS, overlap_tokens
                )
        else:
            # Classify each paragraph, group into same-type runs
            text_chunks = []
            current_run: list[str] = []
            current_type: str | None = None

            for para in paragraphs:
                para_type, _signals = _detect_content_type(para)
                if para_type != current_type and current_run:
                    # Flush the run
                    run_text = '\n\n'.join(current_run)
                    if current_type == 'structured':
                        text_chunks.extend(
                            _chunk_structured_content(
                                run_text,
                                settings.STRUCTURED_CHUNK_TARGET_TOKENS,
                            )
                        )
                    else:
                        text_chunks.extend(
                            chunk_text_by_tokens(
                                run_text,
                                settings.NARRATIVE_CHUNK_TARGET_TOKENS,
                                overlap_tokens,
                            )
                        )
                    current_run = []
                current_type = para_type
                current_run.append(para)

            # Flush final run
            if current_run and current_type:
                run_text = '\n\n'.join(current_run)
                if current_type == 'structured':
                    text_chunks.extend(
                        _chunk_structured_content(
                            run_text,
                            settings.STRUCTURED_CHUNK_TARGET_TOKENS,
                        )
                    )
                else:
                    text_chunks.extend(
                        chunk_text_by_tokens(
                            run_text,
                            settings.NARRATIVE_CHUNK_TARGET_TOKENS,
                            overlap_tokens,
                        )
                    )

        for text_chunk in text_chunks:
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
                )
            )

        text_parts = []
        text_page = None

    for item in section_content:
        if item['type'] == 'table':
            # Flush any pending text before handling the table
            _flush_text()

            # Strip boilerplate and skip tables with empty content
            table_content = strip_boilerplate(item['content'] or '')
            if not table_content or not table_content.strip():
                logger.debug(
                    'skipping_empty_table_chunk',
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
                        )
                    )
            else:
                if not text_parts:
                    text_page = item.get('page_number')
                text_parts.append(content)

    # Flush remaining text after the loop
    _flush_text()

    return chunks


def _merge_undersized_chunks(
    chunks: list[DocumentChunk],
    min_chars: int = settings.CHUNK_MIN_CHARS,
) -> list[DocumentChunk]:
    """Merge undersized Level 2 text chunks with adjacent content.

    Only merges Level 2 text chunks (not tables, not Level 0/1).
    Undersized fragments are prepended to the next normal-sized chunk,
    or appended to the previous one if no next chunk is available.
    Chunk IDs are regenerated after merging.
    """
    if not chunks:
        return chunks

    result: list[DocumentChunk] = []
    pending_merge: str | None = None
    pending_page: int | None = None

    for chunk in chunks:
        # Non-Level-2 or table chunks pass through unchanged
        if chunk.chunk_level != CHUNK_LEVEL_TEXT or chunk.is_table:
            if pending_merge and result:
                # Append pending to last result chunk
                last = result[-1]
                merged_content = f'{last.content}\n{pending_merge}'
                last.content = merged_content
                last.chunk_id = _generate_deterministic_chunk_id(
                    last.document_id,
                    merged_content,
                    last.chunk_level,
                    last.section_header,
                )
                pending_merge = None
                pending_page = None
            result.append(chunk)
            continue

        content = chunk.content.strip()

        if len(content) < min_chars:
            if pending_merge:
                pending_merge += f'\n{content}'
            else:
                pending_merge = content
                pending_page = chunk.page_number
            continue

        # Normal-sized chunk — prepend any pending text
        if pending_merge:
            merged_content = f'{pending_merge}\n{content}'
            chunk.content = merged_content
            chunk.page_number = pending_page or chunk.page_number
            chunk.chunk_id = _generate_deterministic_chunk_id(
                chunk.document_id,
                merged_content,
                chunk.chunk_level,
                chunk.section_header,
            )
            pending_merge = None
            pending_page = None

        result.append(chunk)

    # Handle trailing pending merge
    if pending_merge and result:
        last = result[-1]
        if last.chunk_level == CHUNK_LEVEL_TEXT and not last.is_table:
            merged_content = f'{last.content}\n{pending_merge}'
            last.content = merged_content
            last.chunk_id = _generate_deterministic_chunk_id(
                last.document_id, merged_content, last.chunk_level, last.section_header
            )
        else:
            # Create standalone chunk from pending
            standalone_id = _generate_deterministic_chunk_id(
                last.document_id, pending_merge, CHUNK_LEVEL_TEXT, last.section_header
            )
            result.append(
                DocumentChunk(
                    chunk_id=standalone_id,
                    document_id=last.document_id,
                    content=pending_merge,
                    parent_id=last.parent_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=last.section_header,
                    page_number=pending_page,
                    is_table=False,
                )
            )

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


def _build_chunk_description(  # noqa: PLR0912
    metadata: DocumentMetadata | None,
    section_header: str | None,
    is_table: bool,
    chunk_content: str | None = None,
) -> str:
    """Build a synthetic natural-language description for a chunk.

    This description bridges the vocabulary gap between form-field content
    and natural-language queries. It's prepended to the content before
    embedding but stored separately from the raw content.

    Enhanced with:
    - Form relationship context (what the form is for)
    - Content-signal descriptions (what types of data the chunk contains)

    Args:
        metadata: Document metadata (may be None)
        section_header: Section header text
        is_table: Whether the chunk is table data
        chunk_content: Optional raw chunk content for content-signal analysis

    Returns:
        Description string, or empty string if no metadata available.
    """
    if metadata is None:
        return ''

    parts: list[str] = []

    if metadata.doc_type:
        desc = metadata.doc_description
        if desc:
            parts.append(f'This is {metadata.doc_type} ({desc})')
        else:
            parts.append(f'This is {metadata.doc_type}')

        # Form relationship context
        for form_key, relationship in _FORM_RELATIONSHIPS.items():
            if form_key.lower() in metadata.doc_type.lower():
                parts.append(relationship)
                break

    if metadata.entity_name:
        parts.append(f'for {metadata.entity_name}')

    if metadata.tax_year:
        parts.append(f'tax year {metadata.tax_year}')

    if metadata.jurisdiction:
        parts.append(f'{metadata.jurisdiction}')

    if section_header and section_header not in ('Introduction', 'Document'):
        parts.append(f'Section: {section_header}')

    if is_table:
        parts.append('(table data)')

    if metadata.original_filename:
        parts.append(f'from {metadata.original_filename}')

    if getattr(metadata, 'filer_code', ''):
        parts.append(f'filer: {metadata.filer_code}')
    if getattr(metadata, 'binder_code', ''):
        parts.append(f'binder: {metadata.binder_code}')

    # Content-signal descriptions
    if chunk_content:
        preview = chunk_content[:300]
        if re.search(
            r'\btotal\b|\bgross\b|\bnet\b|\badjusted\b', preview, re.IGNORECASE
        ):
            parts.append('contains summary/total amounts')
        if re.search(r'\bdeduction\b|\bcredit\b|\bexemption\b', preview, re.IGNORECASE):
            parts.append('contains deduction/credit information')
        if re.search(r'\bincome\b|\brevenue\b|\breceipts\b', preview, re.IGNORECASE):
            parts.append('contains income/revenue data')
        if re.search(r'\bdepreciation\b|\bamortization\b', preview, re.IGNORECASE):
            parts.append('contains depreciation/amortization data')

    return ', '.join(parts) + '.' if parts else ''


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
    The combined text is what gets embedded; the raw content is
    stored separately in the 'content' Weaviate property.

    Args:
        content: Raw chunk content
        description: Synthetic description from _build_chunk_description

    Returns:
        Combined text for embedding
    """
    if not description:
        return content
    return f'{description}\n\n{content}'


def _process_form_segments(
    segments: list,
    document_id: str,
    parent_chunk_id: str,
    target_tokens: int,
    overlap_tokens: int,
) -> list[DocumentChunk]:
    """Process form segments into Level 1 section and Level 2 text chunks."""
    chunks: list[DocumentChunk] = []
    for segment in segments:
        if not segment.content_items:
            continue

        section_text_parts = []
        for item in segment.content_items:
            if item['type'] == 'text':
                section_text_parts.append(item['content'])
            elif item['type'] == 'table':
                section_text_parts.append(f'[Table: {item["content"]}]')

        section_chunk_id = _generate_deterministic_chunk_id(
            document_id, segment.form_name, CHUNK_LEVEL_SECTION, segment.form_name
        )

        chunks.append(
            DocumentChunk(
                chunk_id=section_chunk_id,
                document_id=document_id,
                content='\n\n'.join(section_text_parts),
                parent_id=parent_chunk_id,
                chunk_level=CHUNK_LEVEL_SECTION,
                section_header=segment.form_name,
                page_number=segment.start_page,
                is_table=False,
            )
        )

        chunks.extend(
            _create_level_2_chunks(
                segment.content_items,
                document_id,
                section_chunk_id,
                segment.form_name,
                target_tokens,
                overlap_tokens,
            )
        )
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
        chunk.jurisdiction = metadata.jurisdiction
        chunk.doc_description = metadata.doc_description
        chunk.original_filename = metadata.original_filename
        chunk.filer_code = getattr(metadata, 'filer_code', '')
        chunk.binder_code = getattr(metadata, 'binder_code', '')
        chunk.document_number = getattr(metadata, 'document_number', '')
        chunk.chunk_description = _build_chunk_description(
            metadata,
            chunk.section_header,
            chunk.is_table,
            chunk_content=chunk.content
            if chunk.chunk_level == CHUNK_LEVEL_TEXT
            else None,
        )


def _resolve_table_jurisdiction(
    chunk: DocumentChunk,
    state_lookup: dict[str, dict[str, str]],
) -> None:
    """Set jurisdiction on a table chunk when its header covers exactly one state."""
    header_line = chunk.content.split('\n', 1)[0] if chunk.content else ''
    matched_states: set[str] = set()
    for state_name, ident in state_lookup.items():
        abbr = ident.get('abbr', '')
        if state_name in header_line or f'({abbr})' in header_line:
            matched_states.add(state_name)
    if len(matched_states) == 1:
        chunk.jurisdiction = matched_states.pop()


def _enrich_entity_jurisdiction(chunks: list[DocumentChunk]) -> None:
    """Override jurisdiction on entity-labeled chunks from Docling output.

    For chunks whose content starts with 'Entity: StateName — ...', extracts
    the state name and sets it as the chunk's jurisdiction instead of the
    document-level value (typically 'multi-state').
    """
    for chunk in chunks:
        if chunk.chunk_level != CHUNK_LEVEL_TEXT or chunk.is_table:
            continue
        first_line = chunk.content.split('\n', 1)[0]
        m = _ENTITY_LINE_PATTERN.match(first_line)
        if m:
            chunk.jurisdiction = m.group(1).strip()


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
                    break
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

    if is_multi_state:
        # Scan all Level 2 chunks for state mentions
        all_detected_states: set[str] = set()
        per_chunk_states: dict[str, set[str]] = {}

        for chunk in chunks:
            if chunk.chunk_level == CHUNK_LEVEL_TEXT:
                detected = detect_states_in_text(chunk.content)
                per_chunk_states[chunk.chunk_id] = detected
                all_detected_states.update(detected)

        sorted_all = sorted(all_detected_states)

        for chunk in chunks:
            if (
                chunk.jurisdiction
                and chunk.jurisdiction.lower() != 'multi-state'
                and chunk.jurisdiction.lower() != 'various'
            ):
                # Entity-specific chunk already has specific jurisdiction
                chunk.jurisdictions = [chunk.jurisdiction]
            elif per_chunk_states.get(chunk.chunk_id):
                chunk.jurisdictions = sorted(per_chunk_states[chunk.chunk_id])
            else:
                # Propagate all detected states to chunks without specific mentions
                chunk.jurisdictions = sorted_all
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
) -> list[DocumentChunk]:
    """Chunk a Docling JSON document hierarchically.

    Creates a 3-level hierarchy:
    - Level 0: Document metadata (not embedded)
    - Level 1: Sections based on headings (embedded)
    - Level 2: Text chunks with token limits (primary retrieval units)

    Uses two-pass form detection (regex + Haiku) when enabled.

    Args:
        docling_json: Docling JSON output from S3
        document_id: Unique document identifier
        target_tokens: Target tokens per chunk (default: 512)
        overlap_tokens: Overlap tokens between chunks (default: 50)
        metadata: Optional extracted document metadata to propagate to all chunks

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
    from app.services.business_logic.form_splitter import (
        split_document_by_forms,
        split_document_by_forms_enhanced,
    )

    texts = docling_json.get('texts', [])
    tables = docling_json.get('tables', [])

    # Two-pass form detection when enabled
    if settings.ENABLE_HAIKU_FORM_DETECTION:
        segments = await split_document_by_forms_enhanced(texts, tables)
    else:
        segments = split_document_by_forms(texts, tables)

    chunks.extend(
        _process_form_segments(
            segments,
            document_id,
            doc_metadata_chunk.chunk_id,
            target_tokens,
            overlap_tokens,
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

    # Propagate metadata, then override jurisdiction on entity-labeled chunks.
    # _enrich_entity_jurisdiction runs first (content-based extraction);
    # _enrich_excel_entity_chunks can refine further using column identities.
    if metadata is not None:
        _propagate_metadata(chunks, metadata)
        _enrich_entity_jurisdiction(chunks)
        _enrich_excel_entity_chunks(chunks, metadata, docling_json)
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
        input_type='document',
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
                and _detect_content_type(chunk.content) == 'structured'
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

    tolerance = settings.CROSS_REF_DOLLAR_TOLERANCE

    for other_item in other_items:
        target_amount = _parse_dollar_amount(other_item.value)
        if target_amount is None or target_amount == 0:
            continue

        doc_totals, doc_chunk_ids = _aggregate_workpaper_totals(results)

        for doc_id, total in doc_totals.items():
            if (
                abs(target_amount) > 0
                and abs(total - target_amount) / abs(target_amount) < tolerance
            ):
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

    tolerance = settings.CROSS_REF_DOLLAR_TOLERANCE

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
                if (
                    val is not None
                    and abs(total) > 0
                    and abs(val - total) / abs(total) < tolerance
                ):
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
        tenant_collection = collection.with_tenant(organization_id)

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

        # Create tenant if it doesn't exist
        existing_tenants = collection.tenants.get()
        # existing_tenants is a list of tenant names (strings)
        tenant_names = list(existing_tenants) if existing_tenants else []

        if organization_id not in tenant_names:
            logger.info('creating_tenant', tenant_id=organization_id)
            collection.tenants.create(tenants=[organization_id])
            logger.info('tenant_created', tenant_id=organization_id)
        else:
            logger.info('tenant_already_exists', tenant_id=organization_id)

        # Get tenant-specific collection
        tenant_collection = collection.with_tenant(organization_id)

        # Prepare data objects for batch insertion
        inserted_count = 0
        skipped_count = 0

        # Use batch insert for efficiency
        with tenant_collection.batch.dynamic() as batch:
            for chunk in chunks:
                # Prepare properties
                properties = {
                    'chunk_id': chunk.chunk_id,
                    'document_id': chunk.document_id,
                    'content': chunk.content,
                    'parent_id': chunk.parent_id or '',
                    'chunk_level': chunk.chunk_level,
                    'section_header': chunk.section_header or '',
                    'page_number': chunk.page_number or 0,
                    'is_table': chunk.is_table,
                    'doc_type': chunk.doc_type or '',
                    'tax_year': chunk.tax_year or 0,
                    'entity_name': chunk.entity_name or '',
                    'entity_id': chunk.entity_id or '',
                    'jurisdiction': chunk.jurisdiction or '',
                    'doc_description': chunk.doc_description or '',
                    'chunk_description': chunk.chunk_description or '',
                    'structured_data': chunk.structured_data or '',
                    'original_filename': chunk.original_filename or '',
                    'filer_code': chunk.filer_code or '',
                    'binder_code': chunk.binder_code or '',
                    'document_number': chunk.document_number or '',
                    'jurisdictions': chunk.jurisdictions or [],
                    'supports_form_line': chunk.supports_form_line or '',
                }

                # Add object to batch with embedding vector (if available)
                if chunk.embedding is not None:
                    batch.add_object(
                        properties=properties,
                        vector=chunk.embedding,
                    )
                else:
                    # Insert without embedding vector for level 0 and level 1 chunks
                    batch.add_object(
                        properties=properties,
                    )
                    skipped_count += 1
                    logger.debug(
                        'inserting_chunk_without_embedding',
                        chunk_id=chunk.chunk_id,
                        chunk_level=chunk.chunk_level,
                    )
                inserted_count += 1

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
