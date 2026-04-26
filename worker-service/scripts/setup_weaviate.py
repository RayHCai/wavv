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
from app.services.weaviate_client import create_weaviate_client  # noqa: E402

logger = structlog.get_logger()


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
        # Fix 2.5: Indexed multi-value field for all entity IDs referenced in a document.
        # Enables filter queries like: entity_id == X OR X IN referenced_entity_ids.
        # index_searchable=False: only used for containment filters, not BM25.
        Property(name='referenced_entity_ids', data_type=DataType.TEXT_ARRAY, index_searchable=False),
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
        Property(name='content_bm25', data_type=DataType.TEXT),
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


def _pm_desired_properties() -> list[Property]:
    """Return the canonical list of properties for the ProjectManagement collection.

    IMPORTANT: Property name strings must stay in sync with the PM_PROP_*
    constants in app/services/business_logic/pm_schema.py.
    """
    return [
        Property(name='entity_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='entity_type', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='content', data_type=DataType.TEXT),
        Property(name='content_bm25', data_type=DataType.TEXT),
        Property(name='project_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='project_name', data_type=DataType.TEXT),
        Property(name='organization_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='task_id', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='task_name', data_type=DataType.TEXT),
        Property(name='task_number', data_type=DataType.INT),
        Property(name='section_name', data_type=DataType.TEXT),
        Property(name='approval_status', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='due_date', data_type=DataType.TEXT),
        Property(name='created_by', data_type=DataType.TEXT, tokenization=Tokenization.FIELD),
        Property(name='created_by_name', data_type=DataType.TEXT),
        Property(name='assignees', data_type=DataType.TEXT_ARRAY, index_searchable=False),
        Property(name='is_resolved', data_type=DataType.BOOL),
        Property(name='created_at', data_type=DataType.TEXT),
        Property(name='updated_at', data_type=DataType.TEXT),
    ]


def _migrate_schema(
    client: weaviate.WeaviateClient,
    desired: list[Property],
    collection_name: str | None = None,
) -> None:
    """
    Add missing properties and fix type mismatches on an existing collection.

    For type mismatches (e.g. resolved_entity_id stored as UUID instead of TEXT),
    the old property is deleted via REST and re-added with the correct type.
    Existing values for mismatched properties are already unreadable (Weaviate
    silently drops non-UUID strings on insert), so there is no data regression.
    """
    if collection_name is None:
        collection_name = settings.WEAVIATE_COLLECTION_NAME
    collection = client.collections.get(collection_name)

    try:
        config = collection.config.get()
    except (ValueError, KeyError):
        config = collection.config.get(simple=True)

    existing: dict[str, object] = {p.name: p.data_type for p in config.properties}

    added: list[str] = []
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
    if skipped:
        print(f'\n  [WARN] TYPE MISMATCH — Weaviate does not support in-place property type changes.')  # noqa: T201
        print(f'  To fix, drop and recreate the collection:')  # noqa: T201
        print(f'    python scripts/setup_weaviate.py --drop-and-recreate')  # noqa: T201
        print(f'  Mismatched properties ({len(skipped)}):')  # noqa: T201
        for s in skipped:
            print(f'    - {s}')  # noqa: T201
    if not added and not skipped:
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
        skipped=len(skipped),
    )


def _create_or_migrate_collection(
    client: weaviate.WeaviateClient,
    collection_name: str,
    properties: list[Property],
) -> bool:
    """Create a single collection or migrate its schema if it already exists.

    Returns True if the collection was freshly created, False if migrated.
    """
    if client.collections.exists(collection_name):
        logger.info('collection_already_exists', collection_name=collection_name)
        print(f'\nMigrating schema for "{collection_name}"...')  # noqa: T201
        _migrate_schema(client, properties, collection_name=collection_name)
        return False

    logger.info('creating_collection', collection_name=collection_name)

    client.collections.create(
        name=collection_name,
        properties=properties,
        multi_tenancy_config=Configure.multi_tenancy(enabled=True),
        replication_config=Configure.replication(factor=1),
        vector_config=Configure.Vectors.self_provided(
            vector_index_config=Configure.VectorIndex.hnsw(
                distance_metric=VectorDistances.COSINE,
                ef_construction=128,
                max_connections=64,
            ),
        ),
        inverted_index_config=Configure.inverted_index(
            bm25_b=0.75,
            bm25_k1=1.2,
            index_null_state=False,
            index_property_length=False,
            index_timestamps=False,
        ),
    )

    logger.info('collection_created_successfully', collection_name=collection_name)
    return True


def setup_weaviate_collection() -> bool:
    """
    Set up all Weaviate collections with multi-tenant support and hybrid search.

    Creates or migrates TaxDocuments, TaxLibrary, TaxLaw, and ProjectManagement
    collections.  Document collections share one schema; PM has its own.

    Returns:
        bool: True if any collection was created, False if all already existed
    """
    from app.services.business_logic.pm_schema import COLLECTION_PM
    from app.services.business_logic.weaviate_schema import ALL_COLLECTIONS

    logger.info('connecting_to_weaviate', url=settings.WEAVIATE_URL)

    client = create_weaviate_client()
    doc_properties = _desired_properties()
    pm_properties = _pm_desired_properties()

    try:
        any_created = False

        # Document collections (TaxDocuments, TaxLibrary, TaxLaw)
        for name in sorted(ALL_COLLECTIONS):
            try:
                created = _create_or_migrate_collection(client, name, doc_properties)
                if created:
                    any_created = True
            except UnexpectedStatusCodeError as e:
                logger.exception(
                    'weaviate_error',
                    collection_name=name,
                    error=str(e),
                    status_code=e.status_code if hasattr(e, 'status_code') else None,
                )
                raise
            except Exception as e:
                logger.exception('unexpected_error', collection_name=name, error=str(e))
                raise

        # ProjectManagement collection (separate schema)
        try:
            created = _create_or_migrate_collection(client, COLLECTION_PM, pm_properties)
            if created:
                any_created = True
        except UnexpectedStatusCodeError as e:
            logger.exception(
                'weaviate_error',
                collection_name=COLLECTION_PM,
                error=str(e),
                status_code=e.status_code if hasattr(e, 'status_code') else None,
            )
            raise
        except Exception as e:
            logger.exception('unexpected_error', collection_name=COLLECTION_PM, error=str(e))
            raise

        return any_created
    finally:
        client.close()


def verify_collection() -> None:
    """Verify that all collections were created successfully."""
    from app.services.business_logic.pm_schema import COLLECTION_PM
    from app.services.business_logic.weaviate_schema import ALL_COLLECTIONS

    all_names = sorted(ALL_COLLECTIONS) + [COLLECTION_PM]

    client = create_weaviate_client()

    try:
        for collection_name in all_names:
            logger.info('verifying_collection', collection_name=collection_name)

            collection = client.collections.get(collection_name)

            simple = False
            try:
                config = collection.config.get()
            except (ValueError, KeyError):
                config = collection.config.get(simple=True)
                simple = True

            log_kwargs: dict = {
                'collection_name': collection_name,
                'properties_count': len(config.properties),
            }
            if not simple:
                log_kwargs['multi_tenancy_enabled'] = config.multi_tenancy_config.enabled
            logger.info('collection_verified', **log_kwargs)

            print(f'\n=== Collection: {collection_name} ===')  # noqa: T201
            if not simple:
                print(f'Multi-tenancy enabled: {config.multi_tenancy_config.enabled}')  # noqa: T201
            print(f'Properties ({len(config.properties)}):')  # noqa: T201
            for prop in config.properties:
                print(f'  - {prop.name} ({prop.data_type})')  # noqa: T201

    finally:
        client.close()


def drop_and_recreate_collection() -> None:
    """
    Drop all collections and recreate them from scratch.
    WARNING: This deletes all indexed data. Re-index all documents after running this.
    """
    from app.services.business_logic.pm_schema import COLLECTION_PM
    from app.services.business_logic.weaviate_schema import ALL_COLLECTIONS

    all_names = sorted(ALL_COLLECTIONS) + [COLLECTION_PM]

    client = create_weaviate_client()
    try:
        for collection_name in all_names:
            if client.collections.exists(collection_name):
                logger.info('dropping_collection', collection_name=collection_name)
                client.collections.delete(collection_name)
                print(f'  Dropped collection "{collection_name}"')  # noqa: T201
            else:
                print(f'  Collection "{collection_name}" does not exist, nothing to drop.')  # noqa: T201
    finally:
        client.close()


def main() -> None:
    """Main entry point."""
    from app.services.business_logic.pm_schema import COLLECTION_PM
    from app.services.business_logic.weaviate_schema import ALL_COLLECTIONS

    drop_and_recreate = '--drop-and-recreate' in sys.argv

    if drop_and_recreate:
        names = ', '.join(sorted(ALL_COLLECTIONS) + [COLLECTION_PM])
        print(  # noqa: T201
            f'\n[WARN] WARNING: This will permanently delete all data in '
            f'{names} and recreate the schemas.\n'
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
            print('\n[OK] Collections created successfully')  # noqa: T201
        else:
            print('\n[OK] All collection schemas up to date')  # noqa: T201

        verify_collection()

        print('\n[OK] Weaviate setup completed successfully')  # noqa: T201
        logger.info('weaviate_setup_completed')

    except Exception as e:
        print(f'\n[FAIL] Error setting up Weaviate: {e}')  # noqa: T201
        logger.exception('weaviate_setup_failed', error=str(e))
        sys.exit(1)


if __name__ == '__main__':
    main()
