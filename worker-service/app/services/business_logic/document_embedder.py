import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import structlog
import tiktoken
import voyageai
import weaviate

from app.core.config import settings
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
    embedding: list[float] | None = None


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

    # Collect consecutive text runs and tables in order.
    # Tables flush any accumulated text, get their own chunk, then text
    # accumulation resumes.  This keeps table chunks isolated while
    # merging adjacent text items before token-based splitting.
    text_parts: list[str] = []
    text_page: int | None = None  # page of the first text item in the run

    def _flush_text() -> None:
        """Merge accumulated text items, chunk by tokens, and append."""
        nonlocal text_parts, text_page
        if not text_parts:
            return

        merged = '\n'.join(text_parts)
        text_chunks = chunk_text_by_tokens(merged, target_tokens, overlap_tokens)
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

            # Skip tables with empty content
            if not item['content'] or not item['content'].strip():
                logger.debug(
                    'skipping_empty_table_chunk',
                    section_header=current_section_header,
                    page_number=item.get('page_number'),
                )
                continue

            # Tables are never split - each table is a single chunk
            table_chunk_id = _generate_deterministic_chunk_id(
                document_id, item['content'], CHUNK_LEVEL_TEXT, current_section_header
            )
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
            if not text_parts:
                text_page = item.get('page_number')
            text_parts.append(item['content'])

    # Flush remaining text after the loop
    _flush_text()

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
        section_chunk_id = current_section_id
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
        prov_list = text_item.get('prov') or [{}]
        page_num = prov_list[0].get('page', None)

        # Check if this is a heading (start new section)
        if text_type in ['title', 'section_header', 'subtitle']:
            # Process previous section
            process_section()

            # Start new section
            current_section_header = text_content
            current_section_id = _generate_deterministic_chunk_id(
                document_id, text_content, CHUNK_LEVEL_SECTION, text_content
            )
            current_section_content = []
        else:
            # Add to current section
            if current_section_header is None:
                # If no section yet, create a default one
                current_section_header = 'Introduction'
                current_section_id = _generate_deterministic_chunk_id(
                    document_id, 'Introduction', CHUNK_LEVEL_SECTION, 'Introduction'
                )
                current_section_content = []

            current_section_content.append(
                {'type': 'text', 'content': text_content, 'page_number': page_num}
            )

    # Process tables
    for table_item in tables:
        table_text = table_item.get('text', '')
        prov_list = table_item.get('prov') or [{}]
        page_num = prov_list[0].get('page', None)

        if current_section_header is None:
            # If no section yet, create a default one
            current_section_header = 'Introduction'
            current_section_id = _generate_deterministic_chunk_id(
                document_id, 'Introduction', CHUNK_LEVEL_SECTION, 'Introduction'
            )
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
        msg = (
            f'Chunk {chunk.chunk_id} has empty content. ' f'Cannot embed empty strings.'
        )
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
        # Initialize Voyage AI client
        client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)

        # Generate embedding using voyage-finance-2 model
        # This model is specifically designed for financial documents
        result = client.embed(
            texts=[chunk.content],
            model='voyage-finance-2',
            input_type='document',  # Use 'document' for document chunks
        )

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

    # Embed each level-2 chunk
    for chunk in chunks:
        if chunk.chunk_level == CHUNK_LEVEL_TEXT:
            embedding = await embed_chunk(chunk)
            chunk.embedding = embedding

    # Insert the batch into Weaviate
    insertion_result = await insert_chunks_to_vector_db(
        chunks=chunks,
        organization_id=organization_id,
    )

    return {
        'success': True,
        'embedded_count': len([c for c in chunks if c.embedding is not None]),
        'inserted_count': insertion_result.get('inserted_count', 0),
        'batch_size': len(chunks),
    }


def _connect_to_weaviate() -> weaviate.WeaviateClient:
    """Connect to Weaviate based on configuration settings.

    Returns:
        Connected Weaviate client

    Raises:
        ValueError: If WEAVIATE_URL is not configured
    """
    if not settings.WEAVIATE_URL:
        msg = 'WEAVIATE_URL not configured in settings.'
        raise ValueError(msg)

    is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL

    if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
        cloud_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        cloud_host = cloud_url.split(':')[0]
        return weaviate.connect_to_weaviate_cloud(
            cluster_url=f'https://{cloud_host}',
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )

    if settings.WEAVIATE_API_KEY:
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        grpc_port = 50051
        return weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=grpc_port,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )

    url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
    host = url.split(':')[0]
    port = int(url.split(':')[-1]) if ':' in url else 8080
    grpc_port = 50051
    try:
        return weaviate.connect_to_local(
            host=host,
            port=port,
            grpc_port=grpc_port,
        )
    except Exception:
        return weaviate.connect_to_local(
            host=host,
            port=port,
            grpc_port=grpc_port,
            skip_init_checks=True,
        )


async def check_document_exists_in_weaviate(
    document_id: str,
    organization_id: str,
) -> dict[str, Any]:
    """Check if a document already exists in Weaviate.

    Args:
        document_id: Document identifier to check
        organization_id: Organization ID (used as tenant)

    Returns:
        Dictionary with:
        - exists: Boolean indicating if document exists
        - chunk_count: Number of chunks found for this document
    """
    client = _connect_to_weaviate()

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Check if tenant exists
        existing_tenants = collection.tenants.get()
        tenant_names = list(existing_tenants) if existing_tenants else []

        if organization_id not in tenant_names:
            logger.info(
                'tenant_does_not_exist_document_not_in_weaviate',
                tenant_id=organization_id,
                document_id=document_id,
            )
            return {'exists': False, 'chunk_count': 0}

        # Get tenant-specific collection
        tenant_collection = collection.with_tenant(organization_id)

        # Query for chunks with this document_id
        response = tenant_collection.aggregate.over_all(
            filters=weaviate.classes.query.Filter.by_property('document_id').equal(
                document_id
            )
        )

        chunk_count = response.total_count if response.total_count else 0

    except Exception as e:
        logger.exception(
            'document_existence_check_failed',
            document_id=document_id,
            organization_id=organization_id,
            error=str(e),
        )
        # If check fails, assume document doesn't exist to allow retry
        return {'exists': False, 'chunk_count': 0}
    else:
        logger.info(
            'document_existence_check',
            document_id=document_id,
            organization_id=organization_id,
            exists=chunk_count > 0,
            chunk_count=chunk_count,
        )

        return {
            'exists': chunk_count > 0,
            'chunk_count': chunk_count,
        }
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
    client = _connect_to_weaviate()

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

    client = _connect_to_weaviate()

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

    client = _connect_to_weaviate()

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
                    'doc_type': '',  # Can be populated from metadata if needed
                    'tax_year': 0,  # Can be populated from metadata if needed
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


async def embed_document(
    document_id: str,
    document_key: str,
    document_url: str,
    organization_id: str,
    embedding_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Embed a document asynchronously with idempotency support.

    Checks if document already exists in Weaviate before embedding.
    If found, deletes existing chunks before re-embedding to ensure consistency.

    Args:
        document_id: Unique document identifier
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        organization_id: Organization ID (used as tenant)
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
        organization_id=organization_id,
    )

    # Check if document already exists in Weaviate (idempotency check)
    existing_doc = await check_document_exists_in_weaviate(document_id, organization_id)

    if existing_doc['exists']:
        logger.warning(
            'document_already_exists_in_weaviate_deleting',
            document_id=document_id,
            organization_id=organization_id,
            existing_chunk_count=existing_doc['chunk_count'],
        )

        # Delete existing chunks to ensure clean re-embedding
        try:
            deletion_result = await delete_document_from_weaviate(
                document_id, organization_id
            )
            logger.info(
                'existing_chunks_deleted_before_reembedding',
                document_id=document_id,
                deleted_count=deletion_result['deleted_count'],
            )
        except Exception as e:
            logger.exception(
                'failed_to_delete_existing_chunks_continuing_anyway',
                document_id=document_id,
                error=str(e),
            )
            # Continue with embedding even if deletion fails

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

        # Embed level 2 chunks only
        for chunk in chunks:
            if chunk.chunk_level == CHUNK_LEVEL_TEXT:
                embedding = await embed_chunk(chunk)
                chunk.embedding = embedding

        # Insert chunks into vector database
        insertion_result = await insert_chunks_to_vector_db(
            chunks=chunks,
            organization_id=organization_id,
        )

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
            'inserted_to_vector_db': insertion_result['inserted_count'],
            'chunks_without_embedding': insertion_result['chunks_without_embedding'],
            'message': 'Document embedded and stored successfully',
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
