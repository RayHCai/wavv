#!/usr/bin/env python3
"""
Script to view document chunks stored in Weaviate.

Usage:
    # View all chunks for a tenant
    python scripts/view_chunks.py --tenant <sharepoint_site_id>

    # View chunks for a specific document
    python scripts/view_chunks.py --tenant <sharepoint_site_id> --document <document_id>

    # View with limit
    python scripts/view_chunks.py --tenant <sharepoint_site_id> --limit 10
"""

import argparse
import sys
from pathlib import Path

# Add project root to path
project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import structlog  # noqa: E402
import weaviate  # noqa: E402

from app.core.config import settings  # noqa: E402

logger = structlog.get_logger()


def view_chunks(
    tenant_id: str,
    document_id: str | None = None,
    limit: int = 100,
) -> None:
    """View chunks from Weaviate.

    Args:
        tenant_id: Tenant ID (SharePoint site ID)
        document_id: Optional document ID to filter by
        limit: Maximum number of chunks to retrieve
    """
    logger.info(
        'querying_chunks',
        tenant_id=tenant_id,
        document_id=document_id,
        limit=limit,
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
        grpc_port = 50051
        client = weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=grpc_port,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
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
        # Get the collection
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Get tenant-specific collection
        tenant_collection = collection.with_tenant(tenant_id)

        # Build query
        query = tenant_collection.query.fetch_objects(
            limit=limit,
            include_vector=False,  # Don't include embeddings in output (too large)
        )

        # Execute query
        response = query

        # Filter by document_id if provided
        objects = response.objects
        if document_id:
            objects = [
                obj
                for obj in objects
                if obj.properties.get('document_id') == document_id
            ]

        # Display results
        print(f'\n=== Found {len(objects)} chunks ===\n')  # noqa: T201

        for i, obj in enumerate(objects, 1):
            props = obj.properties
            print(f'--- Chunk {i} ---')  # noqa: T201
            print(f'UUID: {obj.uuid}')  # noqa: T201
            print(f'Chunk ID: {props.get("chunk_id")}')  # noqa: T201
            print(f'Document ID: {props.get("document_id")}')  # noqa: T201
            print(f'Parent ID: {props.get("parent_id")}')  # noqa: T201
            print(f'Chunk Level: {props.get("chunk_level")}')  # noqa: T201
            print(f'Section Header: {props.get("section_header")}')  # noqa: T201
            print(f'Page Number: {props.get("page_number")}')  # noqa: T201
            print(f'Is Table: {props.get("is_table")}')  # noqa: T201

            # Show content preview (first 200 chars)
            content = props.get('content', '')
            content_preview = content[:200] + '...' if len(content) > 200 else content
            print(f'Content Preview: {content_preview}')  # noqa: T201
            print(f'Content Length: {len(content)} chars')  # noqa: T201
            print()  # noqa: T201

        # Show statistics
        if objects:
            level_0 = sum(
                1 for obj in objects if obj.properties.get('chunk_level') == 0
            )
            level_1 = sum(
                1 for obj in objects if obj.properties.get('chunk_level') == 1
            )
            level_2 = sum(
                1 for obj in objects if obj.properties.get('chunk_level') == 2
            )
            tables = sum(1 for obj in objects if obj.properties.get('is_table') is True)

            print('=== Statistics ===')  # noqa: T201
            print(f'Total chunks: {len(objects)}')  # noqa: T201
            print(f'Level 0 (Document): {level_0}')  # noqa: T201
            print(f'Level 1 (Section): {level_1}')  # noqa: T201
            print(f'Level 2 (Text): {level_2}')  # noqa: T201
            print(f'Tables: {tables}')  # noqa: T201

    finally:
        client.close()


def list_tenants() -> None:
    """List all tenants in the collection."""
    logger.info('listing_tenants')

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
        grpc_port = 50051
        client = weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=grpc_port,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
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
        # Get the collection
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Get all tenants
        tenants = collection.tenants.get()

        print('\n=== Tenants ===')  # noqa: T201
        if not tenants:
            print('No tenants found')  # noqa: T201
        else:
            for tenant in tenants:
                # tenants is a list of strings (tenant names)
                print(f'- {tenant}')  # noqa: T201

    finally:
        client.close()


def main() -> None:
    """Main entry point."""
    parser = argparse.ArgumentParser(description='View document chunks in Weaviate')
    parser.add_argument(
        '--tenant',
        type=str,
        help='Tenant ID (SharePoint site ID)',
    )
    parser.add_argument(
        '--document',
        type=str,
        help='Document ID to filter by (optional)',
    )
    parser.add_argument(
        '--limit',
        type=int,
        default=100,
        help='Maximum number of chunks to retrieve (default: 100)',
    )
    parser.add_argument(
        '--list-tenants',
        action='store_true',
        help='List all tenants',
    )

    args = parser.parse_args()

    if args.list_tenants:
        list_tenants()
    elif args.tenant:
        view_chunks(
            tenant_id=args.tenant,
            document_id=args.document,
            limit=args.limit,
        )
    else:
        parser.print_help()
        print('\nError: Please provide --tenant or use --list-tenants')  # noqa: T201
        sys.exit(1)


if __name__ == '__main__':
    main()
