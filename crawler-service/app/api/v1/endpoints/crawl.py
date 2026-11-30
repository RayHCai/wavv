"""
Crawl cycle management endpoints.
"""

import structlog
from fastapi import APIRouter, HTTPException

from app.schemas.crawl import (
    TaskStatusResponse,
    TriggerCrawlRequest,
    TriggerCrawlResponse,
    TriggerGeneralCrawlResponse,
)
from app.services.celery_app import celery_app
from app.services.core_api_client import CoreAPIClient
from app.services.cycle_dispatch import create_cycle_and_dispatch, has_running_cycle

logger = structlog.get_logger()

router = APIRouter()


@router.get('/status/{task_id}')
async def get_task_status(task_id: str) -> TaskStatusResponse:
    """
    Check the status of a crawl task by its Celery task ID.
    """
    result = celery_app.AsyncResult(task_id)

    response = TaskStatusResponse(
        task_id=task_id,
        status=result.status,
    )

    if result.ready():
        if result.successful():
            response.result = result.result
        else:
            response.error = str(result.result)

    return response


@router.post('/trigger')
async def trigger_crawl(body: TriggerCrawlRequest) -> TriggerCrawlResponse:
    """
    Manually trigger a crawl for a given source.

    Creates a CrawlCycle in Core API and dispatches the crawl_site Celery task.
    """
    client = CoreAPIClient()

    # Fetch all sources and find the requested one
    sources_resp = await client.get('/api/v1/internal/crawler')
    sources: list[dict] = sources_resp.get('data', [])

    source = next((s for s in sources if s['id'] == body.source_id), None)
    if source is None:
        raise HTTPException(status_code=404, detail='Crawl source not found')

    if source.get('suspended'):
        raise HTTPException(status_code=400, detail='Crawl source is suspended')

    if await has_running_cycle(client, body.source_id):
        raise HTTPException(
            status_code=409, detail='Source already has a running crawl cycle'
        )

    triggered_by = 'manual:admin'
    budget_max_pages = source['maxNewPagesPerCycle']

    result = await create_cycle_and_dispatch(
        client,
        body.source_id,
        triggered_by,
        budget_max_pages,
    )

    logger.info(
        'manual_crawl_triggered',
        source_id=body.source_id,
        cycle_id=result['cycle_id'],
        task_id=result['task_id'],
    )

    return TriggerCrawlResponse(
        cycle_id=result['cycle_id'],
        source_id=body.source_id,
        task_id=result['task_id'],
        triggered_by=triggered_by,
        status='RUNNING',
    )


@router.post('/trigger-all')
async def trigger_general_crawl() -> TriggerGeneralCrawlResponse:
    """
    Trigger a crawl for all eligible (non-suspended, not already running) sources.
    """
    client = CoreAPIClient()

    sources_resp = await client.get('/api/v1/internal/crawler')
    sources: list[dict] = sources_resp.get('data', [])

    triggered_by = 'manual:admin:general'
    cycles: list[TriggerCrawlResponse] = []

    for source in sources:
        source_id = source['id']

        if source.get('suspended'):
            continue

        if await has_running_cycle(client, source_id):
            continue

        budget_max_pages = source['maxNewPagesPerCycle']

        result = await create_cycle_and_dispatch(
            client,
            source_id,
            triggered_by,
            budget_max_pages,
        )

        cycles.append(
            TriggerCrawlResponse(
                cycle_id=result['cycle_id'],
                source_id=source_id,
                task_id=result['task_id'],
                triggered_by=triggered_by,
                status='RUNNING',
            )
        )

    logger.info('general_crawl_triggered', dispatched=len(cycles))

    return TriggerGeneralCrawlResponse(dispatched=len(cycles), cycles=cycles)
