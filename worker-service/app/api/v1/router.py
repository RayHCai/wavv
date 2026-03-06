"""
API v1 router aggregating all endpoint routers.
"""

from fastapi import APIRouter

from app.api.v1.endpoints import chunks, documents, health, tasks

api_router = APIRouter()

# Health check endpoints (no prefix, no auth required)
api_router.include_router(health.router, tags=['health'])

# Task management endpoints
api_router.include_router(tasks.router, prefix='/tasks', tags=['tasks'])

# Chunk retrieval endpoints
api_router.include_router(chunks.router, prefix='/chunks', tags=['chunks'])

# Document management endpoints
api_router.include_router(documents.router, prefix='/documents', tags=['documents'])
