"""
Chunks retrieval endpoint for fetching chunk details by ID.
"""
import structlog
from fastapi import APIRouter, status

from app.schemas.message import ChunksRequest, ChunksResponse
from app.services.business_logic.chat_processor import get_chunks_by_ids

logger = structlog.get_logger()

router = APIRouter()


@router.post(
    '',
    response_model=ChunksResponse,
    status_code=status.HTTP_200_OK,
    summary='Retrieve chunk details by IDs',
)
async def get_chunks(request: ChunksRequest) -> ChunksResponse:
    """
    Retrieve chunk details by their IDs.

    Returns chunk content, metadata, and position information (sibling index)
    for displaying citations in context. Searches across all provided
    SharePoint sites (tenants).

    Args:
        request: Chunks request with chunk_ids and sharepoint_site_ids

    Returns:
        ChunksResponse with chunk details and list of not found IDs
    """
    logger.info(
        'retrieving_chunks',
        num_chunk_ids=len(request.chunk_ids),
        num_sites=len(request.sharepoint_site_ids),
    )

    result = await get_chunks_by_ids(
        chunk_ids=request.chunk_ids,
        sharepoint_site_ids=request.sharepoint_site_ids,
    )

    logger.info(
        'chunks_retrieved',
        num_found=len(result['chunks']),
        num_not_found=len(result['not_found']),
    )

    return ChunksResponse(
        chunks=result['chunks'],
        not_found=result['not_found'],
    )
