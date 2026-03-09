#!/usr/bin/env python3
"""
Migration script to add new properties to an existing Weaviate collection.

Adds: original_filename (TEXT)

Usage:
    python scripts/migrate_weaviate_schema.py
"""

import sys
from pathlib import Path

# Add project root to path
project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import structlog  # noqa: E402
import weaviate  # noqa: E402
from weaviate.classes.config import DataType, Property  # noqa: E402

from app.core.config import settings  # noqa: E402

logger = structlog.get_logger()

# Properties to add in this migration
NEW_PROPERTIES = [
    Property(name='original_filename', data_type=DataType.TEXT),
    Property(name='filer_code', data_type=DataType.TEXT),
    Property(name='binder_code', data_type=DataType.TEXT),
    Property(name='document_number', data_type=DataType.TEXT),
]


def _connect() -> weaviate.WeaviateClient:
    """Connect to Weaviate using the same logic as setup_weaviate.py."""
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
        return weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=50051,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
        )

    url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
    host = url.split(':')[0]
    port = int(url.split(':')[-1]) if ':' in url else 8080
    return weaviate.connect_to_local(host=host, port=port, grpc_port=50051)


def migrate():
    """Add new properties to the existing collection."""
    logger.info('connecting_to_weaviate', url=settings.WEAVIATE_URL)
    client = _connect()

    try:
        if not client.collections.exists(settings.WEAVIATE_COLLECTION_NAME):
            logger.error(
                'collection_not_found',
                collection=settings.WEAVIATE_COLLECTION_NAME,
            )
            print(f'Collection {settings.WEAVIATE_COLLECTION_NAME} does not exist. '
                  'Run setup_weaviate.py first.')
            return

        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
        existing_config = collection.config.get()
        existing_names = {p.name for p in existing_config.properties}

        for prop in NEW_PROPERTIES:
            if prop.name in existing_names:
                logger.info('property_already_exists', property=prop.name)
                print(f'  Skipped {prop.name} (already exists)')
            else:
                collection.config.add_property(prop)
                logger.info('property_added', property=prop.name)
                print(f'  Added {prop.name}')

        print('Migration complete.')
    finally:
        client.close()


if __name__ == '__main__':
    migrate()
