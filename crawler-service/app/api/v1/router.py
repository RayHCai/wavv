"""
API v1 router aggregating all endpoint routers.
"""

from fastapi import APIRouter

from app.api.v1.endpoints import crawl, health

api_router = APIRouter()

# Health check endpoints (no prefix, no auth required)
api_router.include_router(health.router, tags=['health'])

# Crawl cycle management endpoints
api_router.include_router(crawl.router, prefix='/crawl', tags=['crawl'])
