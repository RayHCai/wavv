"""
Pydantic schemas for crawl cycle requests and responses.

Models mirror the Prisma CrawlCycle / CrawlSource / UrlRegistry enums defined
in core-api/prisma/schemas/url-registry.prisma.
"""

from pydantic import BaseModel


class TaskStatusResponse(BaseModel):
    """Generic Celery task status check."""

    task_id: str
    status: str
    result: dict | None = None
    error: str | None = None


class TriggerCrawlRequest(BaseModel):
    """Request body for manually triggering a crawl."""

    source_id: str


class TriggerCrawlResponse(BaseModel):
    """Response after dispatching a manual crawl."""

    cycle_id: str
    source_id: str
    task_id: str
    triggered_by: str
    status: str


class TriggerGeneralCrawlResponse(BaseModel):
    """Response after dispatching a general crawl across all eligible sources."""

    dispatched: int
    cycles: list[TriggerCrawlResponse]
