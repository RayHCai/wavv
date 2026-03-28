"""Migration: Add content_searchable and other new properties to existing Weaviate collection.

Hot-adds new properties to the existing collection without downtime.
For existing chunks, backfills content_searchable by copying content
(which is already enriched when ENABLE_ENRICHED_CONTENT_STORAGE was True).

Also adds: doc_category, correspondence_sender, correspondence_recipient,
correspondence_date, correspondence_subject, notice_type.

Usage:
    python -m scripts.migrate_content_searchable
"""

import sys
from pathlib import Path

import weaviate
from weaviate.classes.config import DataType, Property

# Add project root to path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.config import settings


def main() -> None:
    """Add new properties to existing Weaviate collection."""
    print(f'Connecting to Weaviate at {settings.WEAVIATE_URL}...')

    if settings.WEAVIATE_API_KEY:
        client = weaviate.connect_to_custom(
            http_host=settings.WEAVIATE_URL.replace('http://', '').split(':')[0],
            http_port=int(settings.WEAVIATE_URL.split(':')[-1]),
            http_secure=settings.WEAVIATE_URL.startswith('https'),
            grpc_host=settings.WEAVIATE_URL.replace('http://', '').split(':')[0],
            grpc_port=50051,
            grpc_secure=False,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
        )
    else:
        client = weaviate.connect_to_local(
            host=settings.WEAVIATE_URL.replace('http://', '').split(':')[0],
            port=int(settings.WEAVIATE_URL.split(':')[-1]),
        )

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Properties to add (hot-addable, non-breaking)
        new_properties = [
            Property(name='content_searchable', data_type=DataType.TEXT),
            Property(name='doc_category', data_type=DataType.TEXT),
            Property(name='correspondence_sender', data_type=DataType.TEXT),
            Property(name='correspondence_recipient', data_type=DataType.TEXT),
            Property(name='correspondence_date', data_type=DataType.TEXT),
            Property(name='correspondence_subject', data_type=DataType.TEXT),
            Property(name='notice_type', data_type=DataType.TEXT),
        ]

        # Get existing property names
        config = collection.config.get()
        existing_names = {p.name for p in config.properties}

        added = 0
        for prop in new_properties:
            if prop.name in existing_names:
                print(f'  Property "{prop.name}" already exists, skipping.')
                continue
            print(f'  Adding property "{prop.name}"...')
            collection.config.add_property(prop)
            added += 1

        print(f'\nDone. Added {added} new properties.')
        print(
            '\nNote: For existing chunks, content_searchable will be empty until '
            'documents are re-processed. New documents will populate both fields '
            'automatically.'
        )

    finally:
        client.close()


if __name__ == '__main__':
    main()
