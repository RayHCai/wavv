"""Correspondence-aware chunking for letters, notices, and emails.

Respects the structural elements of correspondence documents:
- Header block (From, To, Date, Subject, Notice type)
- Body paragraphs
- Signature block
- Thread separators (forwarded/replied messages)

Each structural block becomes a chunk with correspondence-specific metadata.
Skips form splitting entirely — correspondence documents don't have form boundaries.
"""

import re
from dataclasses import dataclass, field
from typing import Any

import structlog

from app.services.business_logic.patterns import (
    CHUNK_LEVEL_SECTION,
    CHUNK_LEVEL_TEXT,
    strip_boilerplate,
)
from app.services.business_logic.text_utils import get_tiktoken_encoding

logger = structlog.get_logger()


@dataclass
class CorrespondenceMetadata:
    """Metadata extracted from a correspondence document."""

    sender: str = ''
    recipient: str = ''
    date: str = ''
    subject: str = ''
    notice_type: str = ''
    referenced_entities: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Structural detection patterns
# ---------------------------------------------------------------------------

# Header field patterns
_HEADER_FROM = re.compile(r'^(?:From|Sender)\s*:\s*(.+)', re.IGNORECASE | re.MULTILINE)
_HEADER_TO = re.compile(
    r'^(?:To|Recipient|Addressee)\s*:\s*(.+)', re.IGNORECASE | re.MULTILINE
)
_HEADER_DATE = re.compile(r'^Date\s*:\s*(.+)', re.IGNORECASE | re.MULTILINE)
_HEADER_SUBJECT = re.compile(
    r'^(?:Subject|RE|Re)\s*:\s*(.+)', re.IGNORECASE | re.MULTILINE
)
_NOTICE_TYPE = re.compile(r'\bNotice\s+((?:CP|LT|LP)\d+[A-Z]?)\b', re.IGNORECASE)

# Date patterns in body (for letters without explicit "Date:" header)
_STANDALONE_DATE = re.compile(
    r'(?:January|February|March|April|May|June|July|August|September|October|November|December)'
    r'\s+\d{1,2},?\s+\d{4}',
    re.IGNORECASE,
)

# Thread separators
_THREAD_SEPARATOR = re.compile(
    r'(?:^|\n)\s*(?:'
    r'---\s*Original\s+Message\s*---'
    r'|---\s*Forwarded\s*---'
    r'|From:.*?Sent:.*?To:'
    r'|On\s+.+wrote:'
    r')\s*(?:\n|$)',
    re.IGNORECASE | re.DOTALL,
)

# Signature patterns (match line that starts a signature block)
_SIGNATURE_STARTERS = re.compile(
    r'^\s*(?:Sincerely|Regards|Best\s+regards|Respectfully|Thank\s+you|Yours\s+(?:truly|faithfully))',
    re.IGNORECASE | re.MULTILINE,
)

# Greeting/salutation pattern (marks start of body)
_GREETING = re.compile(
    r'^\s*(?:Dear\s+.+|To\s+Whom\s+It\s+May\s+Concern)',
    re.IGNORECASE | re.MULTILINE,
)


def _extract_correspondence_metadata(text: str) -> CorrespondenceMetadata:
    """Extract correspondence-specific metadata from document text."""
    meta = CorrespondenceMetadata()

    m = _HEADER_FROM.search(text[:2000])
    if m:
        meta.sender = m.group(1).strip()

    m = _HEADER_TO.search(text[:2000])
    if m:
        meta.recipient = m.group(1).strip()

    m = _HEADER_DATE.search(text[:2000])
    if m:
        meta.date = m.group(1).strip()
    elif not meta.date:
        m = _STANDALONE_DATE.search(text[:1000])
        if m:
            meta.date = m.group(0).strip()

    m = _HEADER_SUBJECT.search(text[:2000])
    if m:
        meta.subject = m.group(1).strip()

    m = _NOTICE_TYPE.search(text)
    if m:
        meta.notice_type = m.group(1).upper()

    return meta


@dataclass
class _StructuralBlock:
    """Internal representation of a structural block in a correspondence."""

    block_type: str  # 'header', 'body', 'signature', 'thread_reply'
    content: str
    page_number: int | None = None


def _parse_correspondence_structure(
    texts: list[dict[str, Any]],
) -> list[_StructuralBlock]:
    """Split text items into structural blocks.

    Identifies: header, body paragraphs, signature, thread replies.
    """
    # Merge all text content with page tracking
    all_text = '\n'.join(
        item.get('text', '') for item in texts if item.get('text', '').strip()
    )
    if not all_text.strip():
        return []

    all_text = strip_boilerplate(all_text)
    first_page = None
    for item in texts:
        prov_list = item.get('prov') or [{}]
        for prov in prov_list:
            pn = prov.get('page_no') or prov.get('page')
            if pn is not None:
                first_page = int(pn)
                break
        if first_page is not None:
            break

    blocks: list[_StructuralBlock] = []

    # Split by thread separators first
    thread_parts = _THREAD_SEPARATOR.split(all_text)

    for i, raw_part in enumerate(thread_parts):
        part = raw_part.strip()
        if not part:
            continue

        if i > 0:
            # This is a reply/forwarded section
            blocks.append(
                _StructuralBlock(
                    block_type='thread_reply',
                    content=part,
                    page_number=first_page,
                )
            )
            continue

        # For the main message, split into header/body/signature
        _split_main_message(part, blocks, first_page)

    return blocks


def _split_main_message(
    text: str,
    blocks: list[_StructuralBlock],
    page_number: int | None,
) -> None:
    """Split a single message into header, body, and signature blocks."""
    lines = text.split('\n')

    # Find where body starts (after greeting or after header fields)
    body_start = 0
    greeting_match = _GREETING.search(text)
    if greeting_match:
        # Header is everything before the greeting line
        greeting_line = text[: greeting_match.start()].count('\n')
        if greeting_line > 0:
            header_text = '\n'.join(lines[:greeting_line]).strip()
            if header_text:
                blocks.append(
                    _StructuralBlock(
                        block_type='header',
                        content=header_text,
                        page_number=page_number,
                    )
                )
        body_start = greeting_line
    else:
        # Check for header fields (From:, To:, Date:)
        header_lines: list[str] = []
        for j, line in enumerate(lines):
            if re.match(r'^(?:From|To|Date|Subject|RE)\s*:', line, re.IGNORECASE):
                header_lines.append(line)
                body_start = j + 1
            elif header_lines and not line.strip():
                body_start = j + 1
                break
            elif header_lines:
                break

        if header_lines:
            blocks.append(
                _StructuralBlock(
                    block_type='header',
                    content='\n'.join(header_lines),
                    page_number=page_number,
                )
            )

    # Find signature block
    body_text = '\n'.join(lines[body_start:])
    sig_match = _SIGNATURE_STARTERS.search(body_text)

    if sig_match:
        body_content = body_text[: sig_match.start()].strip()
        sig_content = body_text[sig_match.start() :].strip()

        if body_content:
            blocks.append(
                _StructuralBlock(
                    block_type='body',
                    content=body_content,
                    page_number=page_number,
                )
            )
        if sig_content:
            blocks.append(
                _StructuralBlock(
                    block_type='signature',
                    content=sig_content,
                    page_number=page_number,
                )
            )
    else:
        body_content = body_text.strip()
        if body_content:
            blocks.append(
                _StructuralBlock(
                    block_type='body',
                    content=body_content,
                    page_number=page_number,
                )
            )


# ---------------------------------------------------------------------------
# Chunking
# ---------------------------------------------------------------------------


def _chunk_text_by_sentences(
    text: str,
    target_tokens: int,
    overlap_tokens: int,
) -> list[str]:
    """Chunk text respecting sentence boundaries."""
    encoding = get_tiktoken_encoding()

    sentences = re.split(r'(?<=[.!?])\s+', text)
    chunks: list[str] = []
    current: list[str] = []
    current_tokens = 0

    for sentence in sentences:
        sent_tokens = len(encoding.encode(sentence))
        if current_tokens + sent_tokens > target_tokens and current:
            chunks.append(' '.join(current))
            # Overlap: keep last few sentences
            overlap_text = ' '.join(current)
            overlap_count = len(encoding.encode(overlap_text))
            while current and overlap_count > overlap_tokens:
                removed = current.pop(0)
                overlap_count -= len(encoding.encode(removed))
            current_tokens = sum(len(encoding.encode(s)) for s in current)
        current.append(sentence)
        current_tokens += sent_tokens

    if current:
        chunks.append(' '.join(current))

    return chunks


def chunk_correspondence(
    texts: list[dict[str, Any]],
    document_id: str,
    parent_chunk_id: str,
    target_tokens: int = 512,
    overlap_tokens: int = 75,
) -> tuple[list[Any], CorrespondenceMetadata] | None:
    """Chunk correspondence document respecting structural elements.

    Args:
        texts: Docling text items
        document_id: Document ID
        parent_chunk_id: Parent Level 0 chunk ID
        target_tokens: Target tokens per chunk
        overlap_tokens: Overlap tokens between chunks

    Returns:
        List of DocumentChunk objects
    """
    from app.services.business_logic.document_embedder import (
        DocumentChunk,
        _generate_deterministic_chunk_id,
    )

    blocks = _parse_correspondence_structure(texts)
    if not blocks:
        return None

    # Extract metadata from full text
    full_text = '\n'.join(item.get('text', '') for item in texts)
    corr_meta = _extract_correspondence_metadata(full_text)

    chunks: list[DocumentChunk] = []

    # Create Level 1 section chunk for the correspondence.
    # Uses deterministic IDs (hex, no hyphens) for:
    # - Resume support (same document → same chunk IDs)
    # - Weaviate filter compatibility (word tokenization splits on hyphens)
    section_header = (
        f'Correspondence: {corr_meta.subject or corr_meta.notice_type or "Letter"}'
    )
    section_chunk_id = _generate_deterministic_chunk_id(
        document_id, section_header, CHUNK_LEVEL_SECTION, section_header
    )
    section_chunk = DocumentChunk(
        chunk_id=section_chunk_id,
        document_id=document_id,
        content='',
        parent_id=parent_chunk_id,
        chunk_level=CHUNK_LEVEL_SECTION,
        section_header=section_header,
        page_number=blocks[0].page_number if blocks else None,
        is_table=False,
    )
    chunks.append(section_chunk)

    for block in blocks:
        # Header and small signature blocks → standalone chunks
        if (
            block.block_type in ('header', 'signature')
            and len(block.content) < target_tokens * 4
        ):
            chunk = DocumentChunk(
                chunk_id=_generate_deterministic_chunk_id(
                    document_id,
                    block.content,
                    CHUNK_LEVEL_TEXT,
                    block.block_type,
                ),
                document_id=document_id,
                content=block.content,
                parent_id=section_chunk_id,
                chunk_level=CHUNK_LEVEL_TEXT,
                section_header=f'[{block.block_type.title()}]',
                page_number=block.page_number,
                is_table=False,
            )
            chunks.append(chunk)
        elif block.block_type in ('body', 'thread_reply'):
            # Body and thread replies → sentence-boundary chunking
            text_chunks = _chunk_text_by_sentences(
                block.content, target_tokens, overlap_tokens
            )
            header = '[Body]' if block.block_type == 'body' else '[Thread Reply]'
            for tc in text_chunks:
                chunk = DocumentChunk(
                    chunk_id=_generate_deterministic_chunk_id(
                        document_id,
                        tc,
                        CHUNK_LEVEL_TEXT,
                        header,
                    ),
                    document_id=document_id,
                    content=tc,
                    parent_id=section_chunk_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=header,
                    page_number=block.page_number,
                    is_table=False,
                )
                chunks.append(chunk)
        else:
            # Fallback: chunk as body
            text_chunks = _chunk_text_by_sentences(
                block.content, target_tokens, overlap_tokens
            )
            for tc in text_chunks:
                chunk = DocumentChunk(
                    chunk_id=_generate_deterministic_chunk_id(
                        document_id,
                        tc,
                        CHUNK_LEVEL_TEXT,
                        block.block_type,
                    ),
                    document_id=document_id,
                    content=tc,
                    parent_id=section_chunk_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=f'[{block.block_type.title()}]',
                    page_number=block.page_number,
                    is_table=False,
                )
                chunks.append(chunk)

    logger.info(
        'correspondence_chunked',
        document_id=document_id,
        block_count=len(blocks),
        chunk_count=len(chunks),
        has_notice_type=bool(corr_meta.notice_type),
    )

    return chunks, corr_meta
