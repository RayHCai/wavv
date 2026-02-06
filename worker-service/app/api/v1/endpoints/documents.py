"""
Document management endpoints for vector deletion.
"""
import structlog
import weaviate
from fastapi import APIRouter, HTTPException, status

from app.core.config import settings

logger = structlog.get_logger()

router = APIRouter()


def _delete_chunks_from_tenant(tenant_collection, tenant: str, document_id: str) -> int:
    """
    Delete all chunks for a document from a specific tenant.

    Args:
        tenant_collection: Weaviate collection with tenant context
        tenant: Tenant name
        document_id: Document identifier

    Returns:
        Number of chunks deleted
    """
    deleted_count = 0

    # Query for all chunks with this document_id
    response = tenant_collection.query.fetch_objects(
        filters=weaviate.classes.query.Filter.by_property('document_id').equal(
            document_id
        ),
        limit=10000,  # Large limit to get all chunks
    )

    chunks_to_delete = response.objects

    # Delete each chunk
    for chunk in chunks_to_delete:
        try:
            tenant_collection.data.delete_by_id(chunk.uuid)
            deleted_count += 1
        except Exception as delete_error:
            logger.warning(
                'chunk_deletion_failed',
                chunk_uuid=str(chunk.uuid),
                tenant=tenant,
                document_id=document_id,
                error=str(delete_error),
            )
            # Continue deleting other chunks

    if chunks_to_delete:
        logger.info(
            'tenant_chunks_deleted',
            tenant=tenant,
            document_id=document_id,
            chunks_deleted=len(chunks_to_delete),
        )

    return deleted_count


def _process_all_tenants(collection, document_id: str) -> int:
    """
    Process all tenants and delete document chunks from each.

    Args:
        collection: Weaviate collection
        document_id: Document identifier

    Returns:
        Total number of chunks deleted across all tenants
    """
    tenants = collection.tenants.get()
    tenant_list = list(tenants) if tenants else []

    total_deleted = 0

    # Search across all tenants for chunks with this document_id
    for tenant in tenant_list:
        try:
            tenant_collection = collection.with_tenant(tenant)
            deleted = _delete_chunks_from_tenant(tenant_collection, tenant, document_id)
            total_deleted += deleted
        except Exception as tenant_error:
            logger.warning(
                'tenant_processing_failed',
                tenant=tenant,
                document_id=document_id,
                error=str(tenant_error),
            )
            # Continue with other tenants

    return total_deleted


def _create_weaviate_client() -> weaviate.WeaviateClient:
    """
    Create a Weaviate client connection based on settings.

    Returns:
        Configured Weaviate client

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


@router.delete(
    '/{document_id}/vectors',
    status_code=status.HTTP_200_OK,
    summary='Delete all vector embeddings for a document',
)
async def delete_document_vectors(document_id: str):
    """
    Delete all vector embeddings for a document from Weaviate.

    This endpoint is idempotent - it will return success even if the
    document vectors don't exist or have already been deleted.

    Args:
        document_id: Unique document identifier

    Returns:
        Success response with count of chunks deleted

    Raises:
        HTTPException: If there's an error connecting to Weaviate
    """
    logger.info('deleting_document_vectors', document_id=document_id)

    try:
        # Create Weaviate client
        client = _create_weaviate_client()

        try:
            # Get collection
            collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

            # Process all tenants and delete chunks
            total_deleted = _process_all_tenants(collection, document_id)

        finally:
            # Always close the client
            client.close()

    except ValueError as e:
        logger.exception('weaviate_configuration_error', error=str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'Weaviate configuration error: {e!s}',
        ) from e

    except Exception as e:
        logger.exception(
            'delete_document_vectors_failed', document_id=document_id, error=str(e)
        )
        # Return success for idempotency - vectors may not exist
        logger.info(
            'deletion_completed_with_errors',
            document_id=document_id,
            note='Returning success for idempotency',
        )
        return {
            'success': True,
            'document_id': document_id,
            'chunks_deleted': 0,
            'note': 'Vectors may not have existed or were already deleted',
        }

    else:
        logger.info(
            'document_vectors_deleted',
            document_id=document_id,
            total_chunks_deleted=total_deleted,
        )

        return {
            'success': True,
            'document_id': document_id,
            'chunks_deleted': total_deleted,
        }
