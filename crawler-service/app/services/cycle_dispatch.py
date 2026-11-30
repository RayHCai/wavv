"""Shared helpers for creating crawl cycles and dispatching tasks."""

import structlog

from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()


async def has_running_cycle(client: CoreAPIClient, source_id: str) -> bool:
    """Return True if the source already has a RUNNING crawl cycle."""
    cycles_resp = await client.get(
        f'/api/v1/internal/crawler/sources/{source_id}/cycles',
        params={'status': 'RUNNING', 'limit': '1'},
    )
    return bool(cycles_resp.get('data', []))


async def create_cycle_and_dispatch(
    client: CoreAPIClient,
    source_id: str,
    triggered_by: str,
    budget_max_pages: int,
) -> dict:
    """Create a CrawlCycle via the Core API and dispatch a crawl_site task.

    Returns a dict with ``cycle_id`` and ``task_id``.
    """
    from app.services.tasks import crawl_site

    cycle_resp = await client.post(
        '/api/v1/internal/crawler/cycles',
        data={
            'sourceId': source_id,
            'status': 'RUNNING',
            'triggeredBy': triggered_by,
            'budgetMaxPages': budget_max_pages,
        },
    )
    cycle_data = cycle_resp.get('data', {})

    task = crawl_site.delay(
        cycle_id=cycle_data['id'],
        source_id=source_id,
        triggered_by=triggered_by,
        budget_max_pages=budget_max_pages,
    )

    return {'cycle_id': cycle_data['id'], 'task_id': task.id}
