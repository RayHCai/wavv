"""
Chunk retrieval endpoint for fetching chunk details by ID.
"""

import structlog
from fastapi import APIRouter, HTTPException, Query, status

from app.schemas.message import ChunkDetail
from app.services.business_logic.chat_processor import get_chunks_by_ids

logger = structlog.get_logger()

router = APIRouter()


@router.get(
    '/{chunk_id}',
    response_model=ChunkDetail,
    status_code=status.HTTP_200_OK,
    summary='Retrieve chunk details by ID',
)
async def get_chunk(
    chunk_id: str,
    organization_id: str = Query(..., description='Organization ID (used as tenant)'),
) -> ChunkDetail:
    """
    Retrieve a single chunk's details by its ID, including the associated document ID.
    """
    logger.info(
        'retrieving_chunk',
        chunk_id=chunk_id,
        organization_id=organization_id,
    )

    result = await get_chunks_by_ids(
        chunk_ids=[chunk_id],
        organization_id=organization_id,
    )

    if not result['chunks']:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Chunk {chunk_id} not found',
        )

    return ChunkDetail(**result['chunks'][0])
