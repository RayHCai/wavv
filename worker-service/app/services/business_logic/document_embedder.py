import json
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import structlog
import tiktoken

from app.services.business_logic.document_utils import download_document

logger = structlog.get_logger()

# Chunk level constants
CHUNK_LEVEL_DOCUMENT = 0
CHUNK_LEVEL_SECTION = 1
CHUNK_LEVEL_TEXT = 2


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


def count_tokens(text: str, encoding_name: str = 'cl100k_base') -> int:
    """Count the number of tokens in a text string.

    Args:
        text: The text to count tokens for
        encoding_name: The tokenizer encoding to use (default: cl100k_base for GPT-4)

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
    target_tokens: int = 512,
    overlap_tokens: int = 50,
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
    doc_chunk_id = str(uuid.uuid4())
    doc_metadata_content = json.dumps(
        {
            'title': doc_title,
            'metadata': doc_metadata,
        }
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


def _create_level_2_chunks(
    section_content: list[dict[str, Any]],
    document_id: str,
    section_chunk_id: str,
    current_section_header: str | None,
    target_tokens: int,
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

    for item in section_content:
        if item['type'] == 'table':
            # Tables are never split - each table is a single chunk
            table_chunk_id = str(uuid.uuid4())
            chunks.append(
                DocumentChunk(
                    chunk_id=table_chunk_id,
                    document_id=document_id,
                    content=item['content'],
                    parent_id=section_chunk_id,
                    chunk_level=CHUNK_LEVEL_TEXT,
                    section_header=current_section_header,
                    page_number=item.get('page_number'),
                    is_table=True,
                )
            )
        elif item['type'] == 'text':
            # Regular text - chunk by tokens
            text_chunks = chunk_text_by_tokens(
                item['content'], target_tokens, overlap_tokens
            )
            for text_chunk in text_chunks:
                text_chunk_id = str(uuid.uuid4())
                chunks.append(
                    DocumentChunk(
                        chunk_id=text_chunk_id,
                        document_id=document_id,
                        content=text_chunk,
                        parent_id=section_chunk_id,
                        chunk_level=CHUNK_LEVEL_TEXT,
                        section_header=current_section_header,
                        page_number=item.get('page_number'),
                        is_table=False,
                    )
                )

    return chunks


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
    section_chunk_id = str(uuid.uuid4())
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
        text_chunk_id = str(uuid.uuid4())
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


def chunk_docling_document(  # noqa: PLR0915
    docling_json: dict[str, Any],
    document_id: str,
    target_tokens: int = 512,
    overlap_tokens: int = 50,
) -> list[DocumentChunk]:
    """Chunk a Docling JSON document hierarchically.

    Creates a 3-level hierarchy:
    - Level 0: Document metadata (not embedded)
    - Level 1: Sections based on headings (embedded)
    - Level 2: Text chunks with token limits (primary retrieval units)

    Args:
        docling_json: Docling JSON output from S3
        document_id: Unique document identifier
        target_tokens: Target tokens per chunk (default: 512)
        overlap_tokens: Overlap tokens between chunks (default: 50)

    Returns:
        List of DocumentChunk objects ready for embedding
    """
    chunks: list[DocumentChunk] = []

    # Extract document metadata
    doc_title = docling_json.get('name', 'Untitled')
    doc_metadata = docling_json.get('metadata', {})

    # Level 0: Document metadata chunk (not embedded)
    doc_metadata_chunk = _create_document_metadata_chunk(
        document_id, doc_title, doc_metadata
    )
    chunks.append(doc_metadata_chunk)
    doc_chunk_id = doc_metadata_chunk.chunk_id

    # Process document structure
    main_text = docling_json.get('main_text', '')
    texts = docling_json.get('texts', [])
    tables = docling_json.get('tables', [])

    # Group content by sections (using headings)
    current_section_id = None
    current_section_header = None
    current_section_content: list[dict[str, Any]] = []

    # Helper function to process accumulated section content
    def process_section() -> None:
        nonlocal current_section_id, current_section_header, current_section_content

        if not current_section_content:
            return

        # Level 1: Section chunk (embedded)
        section_chunk_id = current_section_id or str(uuid.uuid4())
        section_text_parts = []

        for item in current_section_content:
            if item['type'] == 'text':
                section_text_parts.append(item['content'])
            elif item['type'] == 'table':
                section_text_parts.append(f"[Table: {item['content']}]")

        section_full_text = '\n\n'.join(section_text_parts)

        # Add section-level chunk
        chunks.append(
            DocumentChunk(
                chunk_id=section_chunk_id,
                document_id=document_id,
                content=section_full_text,
                parent_id=doc_chunk_id,
                chunk_level=CHUNK_LEVEL_SECTION,
                section_header=current_section_header,
                page_number=current_section_content[0].get('page_number'),
                is_table=False,
            )
        )

        # Level 2: Break section into token-sized chunks
        level_2_chunks = _create_level_2_chunks(
            current_section_content,
            document_id,
            section_chunk_id,
            current_section_header,
            target_tokens,
            overlap_tokens,
        )
        chunks.extend(level_2_chunks)

    # Parse document structure from texts
    for text_item in texts:
        text_type = text_item.get('type', 'text')
        text_content = text_item.get('text', '')
        page_num = text_item.get('prov', [{}])[0].get('page', None)

        # Check if this is a heading (start new section)
        if text_type in ['title', 'section_header', 'subtitle']:
            # Process previous section
            process_section()

            # Start new section
            current_section_id = str(uuid.uuid4())
            current_section_header = text_content
            current_section_content = []
        else:
            # Add to current section
            if current_section_header is None:
                # If no section yet, create a default one
                current_section_id = str(uuid.uuid4())
                current_section_header = 'Introduction'
                current_section_content = []

            current_section_content.append(
                {'type': 'text', 'content': text_content, 'page_number': page_num}
            )

    # Process tables
    for table_item in tables:
        table_text = table_item.get('text', '')
        page_num = table_item.get('prov', [{}])[0].get('page', None)

        if current_section_header is None:
            # If no section yet, create a default one
            current_section_id = str(uuid.uuid4())
            current_section_header = 'Introduction'
            current_section_content = []

        current_section_content.append(
            {'type': 'table', 'content': table_text, 'page_number': page_num}
        )

    # Process final section
    process_section()

    # If no sections were created, process main_text as single section
    if len(chunks) == 1:  # Only document metadata exists
        fallback_chunks = _process_main_text_fallback(
            main_text, document_id, doc_chunk_id, target_tokens, overlap_tokens
        )
        chunks.extend(fallback_chunks)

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


async def embed_document(
    document_id: str,
    document_key: str,
    document_url: str,
    embedding_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Embed a document asynchronously.

    This is a shell implementation that logs the request and returns success.

    Args:
        document_id: Unique document identifier
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        embedding_options: Optional embedding configuration

    Returns:
        Embedding result dictionary
    """
    embedding_options = embedding_options or {}

    logger.info(
        'embedding_document',
        document_id=document_id,
        document_key=document_key,
        document_url=document_url,
    )

    # Download the document from the URL
    file_path = await download_document(document_url, document_key)

    try:
        # Load Docling JSON from downloaded file
        logger.info('loading_docling_json', file_path=file_path)

        with Path(file_path).open(encoding='utf-8') as f:
            docling_json = json.load(f)

        logger.info(
            'docling_json_loaded',
            document_key=document_key,
            has_main_text=bool(docling_json.get('main_text')),
            num_texts=len(docling_json.get('texts', [])),
            num_tables=len(docling_json.get('tables', [])),
        )

        # Chunk the document
        chunks = chunk_docling_document(
            docling_json=docling_json,
            document_id=document_id,
            target_tokens=embedding_options.get('target_tokens', 512),
            overlap_tokens=embedding_options.get('overlap_tokens', 50),
        )

        logger.info(
            'document_chunked_for_embedding',
            document_id=document_id,
            total_chunks=len(chunks),
            level_0_chunks=len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_DOCUMENT]
            ),
            level_1_chunks=len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_SECTION]
            ),
            level_2_chunks=len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_TEXT]
            ),
            table_chunks=len([c for c in chunks if c.is_table]),
        )

        # TODO: Generate embeddings using Voyage AI voyage-finance-2 model
        # TODO: Store chunks and embeddings in database/vector store

        result = {
            'success': True,
            'document_id': document_id,
            'document_key': document_key,
            'document_url': document_url,
            'total_chunks': len(chunks),
            'level_0_chunks': len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_DOCUMENT]
            ),
            'level_1_chunks': len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_SECTION]
            ),
            'level_2_chunks': len(
                [c for c in chunks if c.chunk_level == CHUNK_LEVEL_TEXT]
            ),
            'table_chunks': len([c for c in chunks if c.is_table]),
            'message': 'Document chunked successfully (embeddings pending)',
        }

        logger.info(
            'document_chunked_successfully',
            document_key=document_key,
            total_chunks=len(chunks),
        )

        return result
    finally:
        # Clean up the temporary file
        if Path(file_path).exists():
            Path(file_path).unlink()
            logger.info('temporary_file_cleaned_up', file_path=file_path)
