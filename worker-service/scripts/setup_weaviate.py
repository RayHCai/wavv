#!/usr/bin/env python3
"""
Setup script for Weaviate multi-tenant vector database with hybrid search.

This script creates a Weaviate collection for document chunks with the following features:
- Multi-tenancy support
- Hybrid search (BM25 + vector search)
- Idempotent operation (safe to re-run)

Usage:
    python scripts/setup_weaviate.py
"""

import sys
from pathlib import Path

# Add project root to path
project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import structlog  # noqa: E402
import weaviate  # noqa: E402
from weaviate.classes.config import (  # noqa: E402
    Configure,
    DataType,
    Property,
    VectorDistances,
)
from weaviate.exceptions import UnexpectedStatusCodeError  # noqa: E402

from app.core.config import settings  # noqa: E402

logger = structlog.get_logger()


def setup_weaviate_collection() -> bool:
    """
    Set up Weaviate collection with multi-tenant support and hybrid search.

    Returns:
        bool: True if collection was created, False if it already existed
    """
    logger.info('connecting_to_weaviate', url=settings.WEAVIATE_URL)

    # Check if this is a Weaviate Cloud URL
    is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL

    # Connect to Weaviate
    if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
        # Use connect_to_weaviate_cloud for WCS instances
        # Strip port from URL as connect_to_weaviate_cloud handles it automatically
        cloud_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        cloud_host = cloud_url.split(':')[0]  # Remove port if present
        client = weaviate.connect_to_weaviate_cloud(
            cluster_url=f'https://{cloud_host}',
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )
    elif settings.WEAVIATE_API_KEY:
        # Custom deployment with API key
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        client = weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=50051,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
        )
    else:
        # Local connection without authentication
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        grpc_port = 50051
        try:
            client = weaviate.connect_to_local(
                host=host,
                port=port,
                grpc_port=grpc_port,
            )
        except Exception as e:
            logger.warning(
                'grpc_connection_failed_retrying',
                error=str(e),
                message='Retrying with skip_init_checks=True',
            )
            client = weaviate.connect_to_local(
                host=host,
                port=port,
                grpc_port=grpc_port,
                skip_init_checks=True,
            )

    try:
        # Check if collection already exists
        if client.collections.exists(settings.WEAVIATE_COLLECTION_NAME):
            logger.info(
                'collection_already_exists',
                collection_name=settings.WEAVIATE_COLLECTION_NAME,
            )
            return False

        logger.info(
            'creating_collection',
            collection_name=settings.WEAVIATE_COLLECTION_NAME,
        )

        # Define collection properties
        properties = [
            Property(name='chunk_id', data_type=DataType.TEXT),
            Property(name='document_id', data_type=DataType.TEXT),
            Property(name='content', data_type=DataType.TEXT),
            Property(name='parent_id', data_type=DataType.TEXT),
            Property(name='chunk_level', data_type=DataType.INT),
            Property(name='section_header', data_type=DataType.TEXT),
            Property(name='page_number', data_type=DataType.INT),
            Property(name='is_table', data_type=DataType.BOOL),
            Property(name='doc_type', data_type=DataType.TEXT),
            Property(name='tax_year', data_type=DataType.INT),
            # P0: Metadata extraction fields
            Property(name='entity_name', data_type=DataType.TEXT),
            Property(name='entity_id', data_type=DataType.TEXT),
            Property(name='resolved_entity_id', data_type=DataType.TEXT),
            Property(name='jurisdiction', data_type=DataType.TEXT),
            Property(name='filing_period_start', data_type=DataType.TEXT),
            Property(name='filing_period_end', data_type=DataType.TEXT),
            Property(name='doc_description', data_type=DataType.TEXT),
            # P2: Synthetic descriptions
            Property(name='chunk_description', data_type=DataType.TEXT),
            # P5: Structured KV extraction
            Property(name='structured_data', data_type=DataType.TEXT),
            # Document identity
            Property(name='original_filename', data_type=DataType.TEXT),
            # Cross-document tracing and discovery
            Property(name='filer_code', data_type=DataType.TEXT),
            Property(name='binder_code', data_type=DataType.TEXT),
            Property(name='document_number', data_type=DataType.TEXT),
            # Multi-jurisdiction tagging
            Property(name='jurisdictions', data_type=DataType.TEXT_ARRAY),
            # Form-line cross-referencing
            Property(name='supports_form_line', data_type=DataType.TEXT),
            # Phase 4: Document-type classification
            Property(name='document_category', data_type=DataType.TEXT),
            # Phase 5: Enriched content for BM25 (separate from raw content for embedding)
            Property(name='content_searchable', data_type=DataType.TEXT),
            # Phase 6: Correspondence metadata
            Property(name='correspondence_sender', data_type=DataType.TEXT),
            Property(name='correspondence_recipient', data_type=DataType.TEXT),
            Property(name='correspondence_date', data_type=DataType.TEXT),
            Property(name='correspondence_subject', data_type=DataType.TEXT),
            Property(name='notice_type', data_type=DataType.TEXT),
        ]

        # Create collection with multi-tenancy and hybrid search enabled
        client.collections.create(
            name=settings.WEAVIATE_COLLECTION_NAME,
            properties=properties,
            # Enable multi-tenancy
            multi_tenancy_config=Configure.multi_tenancy(enabled=True),
            # Configure vectorizer (using Voyage AI for embeddings)
            # You can change this to use a different vectorizer or model
            vectorizer_config=Configure.Vectorizer.none(),  # Assuming embeddings are provided externally
            # Configure vector index for similarity search
            vector_index_config=Configure.VectorIndex.hnsw(
                distance_metric=VectorDistances.COSINE,
                ef_construction=128,
                max_connections=64,
            ),
            # Enable inverted index for hybrid search (BM25)
            inverted_index_config=Configure.inverted_index(
                bm25_b=0.75,
                bm25_k1=1.2,
                index_null_state=True,
                index_property_length=True,
                index_timestamps=True,
            ),
        )

        logger.info(
            'collection_created_successfully',
            collection_name=settings.WEAVIATE_COLLECTION_NAME,
        )

    except UnexpectedStatusCodeError as e:
        logger.exception(
            'weaviate_error',
            error=str(e),
            status_code=e.status_code if hasattr(e, 'status_code') else None,
        )
        raise
    except Exception as e:
        logger.exception('unexpected_error', error=str(e))
        raise
    else:
        return True
    finally:
        client.close()


def verify_collection() -> None:
    """Verify that the collection was created successfully."""
    logger.info(
        'verifying_collection', collection_name=settings.WEAVIATE_COLLECTION_NAME
    )

    # Check if this is a Weaviate Cloud URL
    is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL

    # Connect to Weaviate
    if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
        cloud_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        cloud_host = cloud_url.split(':')[0]
        client = weaviate.connect_to_weaviate_cloud(
            cluster_url=f'https://{cloud_host}',
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )
    elif settings.WEAVIATE_API_KEY:
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        client = weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=50051,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
        )
    else:
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        grpc_port = 50051
        try:
            client = weaviate.connect_to_local(
                host=host,
                port=port,
                grpc_port=grpc_port,
            )
        except Exception:
            client = weaviate.connect_to_local(
                host=host,
                port=port,
                grpc_port=grpc_port,
                skip_init_checks=True,
            )

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Use simple=True to avoid client/server enum mismatches
        # (e.g. 'TimeBasedResolution' not recognized by older clients)
        simple = False
        try:
            config = collection.config.get()
        except (ValueError, KeyError):
            config = collection.config.get(simple=True)
            simple = True

        log_kwargs: dict = {
            'collection_name': settings.WEAVIATE_COLLECTION_NAME,
            'properties_count': len(config.properties),
        }
        if not simple:
            log_kwargs['multi_tenancy_enabled'] = config.multi_tenancy_config.enabled
        logger.info('collection_verified', **log_kwargs)

        # Print collection details
        print(f'\n=== Collection: {settings.WEAVIATE_COLLECTION_NAME} ===')  # noqa: T201
        if not simple:
            print(f'Multi-tenancy enabled: {config.multi_tenancy_config.enabled}')  # noqa: T201
        print('Properties:')  # noqa: T201
        for prop in config.properties:
            print(f'  - {prop.name} ({prop.data_type})')  # noqa: T201

    finally:
        client.close()


def main() -> None:
    """Main entry point."""
    logger.info('starting_weaviate_setup')

    try:
        created = setup_weaviate_collection()

        if created:
            print(
                f'\n✓ Collection "{settings.WEAVIATE_COLLECTION_NAME}" created successfully'
            )
        else:
            print(
                f'\n✓ Collection "{settings.WEAVIATE_COLLECTION_NAME}" already exists (idempotent)'
            )

        verify_collection()

        print('\n✓ Weaviate setup completed successfully')  # noqa: T201
        logger.info('weaviate_setup_completed')

    except Exception as e:
        print(f'\n✗ Error setting up Weaviate: {e}')  # noqa: T201
        logger.exception('weaviate_setup_failed', error=str(e))
        sys.exit(1)


if __name__ == '__main__':
    main()
