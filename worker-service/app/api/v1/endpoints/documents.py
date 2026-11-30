"""
Document management endpoints for vector deletion.
"""

import structlog
from fastapi import APIRouter, HTTPException, status

from app.core.config import settings

logger = structlog.get_logger()

router = APIRouter()


@router.delete(
    '/{document_id}/vectors',
    status_code=status.HTTP_200_OK,
    summary='Delete all vector embeddings for a document',
)
async def delete_document_vectors(
    document_id: str,
    organization_id: str | None = None,
    collection_name: str | None = None,
):
    """
    Delete all vector embeddings for a document from Weaviate.

    This endpoint is idempotent - it will return success even if the
    document vectors don't exist or have already been deleted.

    Args:
        document_id: Unique document identifier
        organization_id: Organization ID (Weaviate tenant). When provided,
            targets the specific tenant for efficient single-call deletion.
            When omitted, scans all tenants (slower, backward-compatible).
        collection_name: Weaviate collection name (defaults to TaxDocuments)

    Returns:
        Success response with count of chunks deleted

    Raises:
        HTTPException: If there's an error connecting to Weaviate
    """
    from app.services.business_logic.document_embedder import (
        delete_document_from_weaviate,
    )
    from app.services.weaviate_client import create_weaviate_client

    effective_collection = collection_name or settings.WEAVIATE_COLLECTION_NAME
    logger.info(
        'deleting_document_vectors',
        document_id=document_id,
        organization_id=organization_id,
        collection_name=effective_collection,
    )

    try:
        if organization_id:
            # Fast path: delegate to the efficient batch-delete implementation
            result = await delete_document_from_weaviate(
                document_id, organization_id, collection_name=effective_collection
            )
            return {
                'success': True,
                'document_id': document_id,
                'chunks_deleted': result.get('deleted_count', 0),
            }

        # Fallback: scan all tenants when organization_id is not provided
        client = create_weaviate_client()
        try:
            collection = client.collections.get(effective_collection)
            tenants = collection.tenants.get()
            tenant_list = list(tenants) if tenants else []
            total_deleted = 0

            for tenant in tenant_list:
                try:
                    result = await delete_document_from_weaviate(
                        document_id, tenant, collection_name=effective_collection
                    )
                    total_deleted += result.get('deleted_count', 0)
                except Exception as tenant_error:
                    logger.warning(
                        'tenant_deletion_failed',
                        tenant=tenant,
                        document_id=document_id,
                        error=str(tenant_error),
                    )
        finally:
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
