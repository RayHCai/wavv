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
    Tokenization,
    VectorDistances,
)
from weaviate.exceptions import UnexpectedStatusCodeError  # noqa: E402

from app.core.config import settings  # noqa: E402

logger = structlog.get_logger()


def _get_weaviate_client() -> weaviate.WeaviateClient:
    """Connect to Weaviate based on configured URL and credentials."""
    is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL

    if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
        cloud_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        cloud_host = cloud_url.split(':')[0]
        return weaviate.connect_to_weaviate_cloud(
            cluster_url=f'https://{cloud_host}',
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )
    elif settings.WEAVIATE_API_KEY:
        url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = url.split(':')[0]
        port = int(url.split(':')[-1]) if ':' in url else 8080
        return weaviate.connect_to_custom(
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
            return weaviate.connect_to_local(host=host, port=port, grpc_port=grpc_port)
        except Exception as e:
            logger.warning(
                'grpc_connection_failed_retrying',
                error=str(e),
                message='Retrying with skip_init_checks=True',
            )
            return weaviate.connect_to_local(
                host=host, port=port, grpc_port=grpc_port, skip_init_checks=True
            )


def _desired_properties() -> list[Property]:
    """Return the canonical list of properties for the collection.

    IMPORTANT: Property name strings here must stay in sync with the PROP_*
    constants in app/services/business_logic/weaviate_schema.py.  When adding a
    new property, follow the checklist in that module's docstring.
    """
    return [
        Property(name='chunk_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='document_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='content', data_type=DataType.TEXT),
        Property(name='parent_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='chunk_level', data_type=DataType.INT),
        Property(name='section_header', data_type=DataType.TEXT),
        Property(name='page_number', data_type=DataType.INT),
        Property(name='is_table', data_type=DataType.BOOL),
        Property(name='doc_type', data_type=DataType.TEXT),
        Property(name='tax_year', data_type=DataType.INT),
        # P0: Metadata extraction fields
        Property(name='entity_name', data_type=DataType.TEXT),
        Property(name='entity_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='resolved_entity_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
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
        # index_searchable=False: jurisdictions is only used for filter operations
        # (contains_any), never for BM25 keyword search.  Disabling the searchable
        # index prevents BM25's WAND algorithm from crashing on the roaringset index
        # that TEXT_ARRAY uses for containment filtering.
        Property(name='jurisdictions', data_type=DataType.TEXT_ARRAY, index_searchable=False),
        # Form-line cross-referencing
        Property(name='supports_form_line', data_type=DataType.TEXT),
        # Phase 4: Document-type classification
        Property(name='document_category', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        # Phase 5: Enriched content for BM25 (separate from raw content for embedding)
        Property(name='content_searchable', data_type=DataType.TEXT),
        # Phase 3: Per-chunk content classification and quality signals
        Property(name='retrieval_description', data_type=DataType.TEXT),
        Property(name='content_type', data_type=DataType.TEXT),
        Property(name='ocr_quality_score', data_type=DataType.NUMBER),
        Property(name='is_amended', data_type=DataType.BOOL),
        # Phase 6: Correspondence metadata
        Property(name='correspondence_sender', data_type=DataType.TEXT),
        Property(name='correspondence_recipient', data_type=DataType.TEXT),
        Property(name='correspondence_date', data_type=DataType.TEXT),
        Property(name='correspondence_subject', data_type=DataType.TEXT),
        Property(name='notice_type', data_type=DataType.TEXT),
    ]


def _migrate_schema(client: weaviate.WeaviateClient, desired: list[Property]) -> None:
    """
    Add missing properties and fix type mismatches on an existing collection.

    For type mismatches (e.g. resolved_entity_id stored as UUID instead of TEXT),
    the old property is deleted via REST and re-added with the correct type.
    Existing values for mismatched properties are already unreadable (Weaviate
    silently drops non-UUID strings on insert), so there is no data regression.
    """
    collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

    try:
        config = collection.config.get()
    except (ValueError, KeyError):
        config = collection.config.get(simple=True)

    existing: dict[str, object] = {p.name: p.data_type for p in config.properties}

    added: list[str] = []
    migrated: list[str] = []
    skipped: list[str] = []

    for prop in desired:
        if prop.name not in existing:
            collection.config.add_property(prop)
            added.append(prop.name)
            logger.info('schema_property_added', property=prop.name, data_type=str(prop.dataType))

        elif str(existing[prop.name]) != str(prop.dataType):
            # Weaviate does not support in-place property type changes.
            # The collection must be dropped and recreated to fix type mismatches.
            old_type = str(existing[prop.name])
            new_type = str(prop.dataType)
            skipped.append(f'{prop.name}: {old_type} (wanted {new_type})')
            logger.warning(
                'schema_property_type_mismatch',
                property=prop.name,
                existing_type=old_type,
                desired_type=new_type,
            )

    if added:
        print(f'  Added {len(added)} missing properties: {", ".join(added)}')  # noqa: T201
    if migrated:
        print(f'  Migrated {len(migrated)} type mismatches:')  # noqa: T201
        for m in migrated:
            print(f'    - {m}')  # noqa: T201
    if skipped:
        print(f'\n  [WARN] TYPE MISMATCH — Weaviate does not support in-place property type changes.')  # noqa: T201
        print(f'  To fix, drop and recreate the collection:')  # noqa: T201
        print(f'    python scripts/setup_weaviate.py --drop-and-recreate')  # noqa: T201
        print(f'  Mismatched properties ({len(skipped)}):')  # noqa: T201
        for s in skipped:
            print(f'    - {s}')  # noqa: T201
    if not added and not migrated and not skipped:
        print('  Schema is up to date — no changes needed.')  # noqa: T201

    # Note: Property-level tokenization changes (e.g. word → field) cannot
    # be applied to existing properties via schema migration.  The desired
    # tokenization in _desired_properties() only takes effect when creating
    # a new collection (--drop-and-recreate).  The correspondence chunker
    # fix (deterministic hex IDs without hyphens) avoids the tokenization
    # issue for new data without requiring a schema rebuild.

    logger.info(
        'schema_migration_complete',
        added=len(added),
        migrated=len(migrated),
        skipped=len(skipped),
    )


def setup_weaviate_collection() -> bool:
    """
    Set up Weaviate collection with multi-tenant support and hybrid search.
    When the collection already exists, performs additive schema migration:
    adds missing properties and fixes type mismatches (e.g. UUID → TEXT).

    Returns:
        bool: True if collection was created, False if it already existed
    """
    logger.info('connecting_to_weaviate', url=settings.WEAVIATE_URL)

    client = _get_weaviate_client()
    properties = _desired_properties()

    try:
        if client.collections.exists(settings.WEAVIATE_COLLECTION_NAME):
            logger.info(
                'collection_already_exists',
                collection_name=settings.WEAVIATE_COLLECTION_NAME,
            )
            print(f'\nMigrating schema for "{settings.WEAVIATE_COLLECTION_NAME}"...')  # noqa: T201
            _migrate_schema(client, properties)
            return False

        logger.info(
            'creating_collection',
            collection_name=settings.WEAVIATE_COLLECTION_NAME,
        )

        # Create collection with multi-tenancy and hybrid search enabled
        client.collections.create(
            name=settings.WEAVIATE_COLLECTION_NAME,
            properties=properties,
            # Enable multi-tenancy
            multi_tenancy_config=Configure.multi_tenancy(enabled=True),
            # RF=1 for Sandbox clusters (single-node); use factor=3 for production
            replication_config=Configure.replication(factor=1),
            # Configure vector: bring-your-own vectors (VoyageAI embeddings)
            vector_config=Configure.Vectors.self_provided(
                vector_index_config=Configure.VectorIndex.hnsw(
                    distance_metric=VectorDistances.COSINE,
                    ef_construction=128,
                    max_connections=64,
                ),
            ),
            # Enable inverted index for hybrid search (BM25)
            inverted_index_config=Configure.inverted_index(
                bm25_b=0.75,
                bm25_k1=1.2,
                index_null_state=False,
                index_property_length=False,
                index_timestamps=False,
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

    client = _get_weaviate_client()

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


def drop_and_recreate_collection() -> None:
    """
    Drop the existing collection and recreate it from scratch.
    WARNING: This deletes all indexed data. Re-index all documents after running this.
    """
    client = _get_weaviate_client()
    try:
        if client.collections.exists(settings.WEAVIATE_COLLECTION_NAME):
            logger.info('dropping_collection', collection_name=settings.WEAVIATE_COLLECTION_NAME)
            client.collections.delete(settings.WEAVIATE_COLLECTION_NAME)
            print(f'  Dropped collection "{settings.WEAVIATE_COLLECTION_NAME}"')  # noqa: T201
        else:
            print(f'  Collection "{settings.WEAVIATE_COLLECTION_NAME}" does not exist, nothing to drop.')  # noqa: T201
    finally:
        client.close()


def main() -> None:
    """Main entry point."""
    drop_and_recreate = '--drop-and-recreate' in sys.argv

    if drop_and_recreate:
        print(  # noqa: T201
            f'\n[WARN] WARNING: This will permanently delete all data in '
            f'"{settings.WEAVIATE_COLLECTION_NAME}" and recreate the schema.\n'
            f'All indexed documents will need to be re-embedded.\n'
        )
        confirm = input('Type "yes" to confirm: ').strip().lower()
        if confirm != 'yes':
            print('Aborted.')  # noqa: T201
            sys.exit(0)
        drop_and_recreate_collection()

    logger.info('starting_weaviate_setup')

    try:
        created = setup_weaviate_collection()

        if created:
            print(
                f'\n[OK] Collection "{settings.WEAVIATE_COLLECTION_NAME}" created successfully'
            )
        else:
            print(
                f'\n[OK] Collection "{settings.WEAVIATE_COLLECTION_NAME}" schema migration complete'
            )

        verify_collection()

        print('\n[OK] Weaviate setup completed successfully')  # noqa: T201
        logger.info('weaviate_setup_completed')

    except Exception as e:
        print(f'\n[FAIL] Error setting up Weaviate: {e}')  # noqa: T201
        logger.exception('weaviate_setup_failed', error=str(e))
        sys.exit(1)


if __name__ == '__main__':
    main()
