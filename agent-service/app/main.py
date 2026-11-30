from __future__ import annotations

import logging
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.endpoints.tasks import router as tasks_router
from app.core.config import settings

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logger.info('agent_service_starting environment=%s', settings.ENVIRONMENT)
    yield
    logger.info('agent_service_stopped')


app = FastAPI(
    title=settings.PROJECT_NAME,
    description='Dispatches agent tasks to Celery workers.',
    version='1.0.0',
    lifespan=lifespan,
    docs_url='/docs' if settings.ENVIRONMENT != 'production' else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],  # tighten in production
    allow_methods=['*'],
    allow_headers=['*'],
)

app.include_router(tasks_router, prefix='/api/v1')


@app.get('/health')
async def health() -> dict:
    return {'status': 'ok'}


if __name__ == '__main__':
    uvicorn.run('app.main:app', host=settings.HOST, port=settings.PORT, reload=True)
