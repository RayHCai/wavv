"""
Celery application configuration for the crawler service.
"""

import structlog
from celery import Celery

from app.core.config import settings
from app.core.instrumentation import init_anthropic_instrumentation

init_anthropic_instrumentation()

logger = structlog.get_logger()

# Initialize Celery app
celery_app = Celery(
    'crawler_service',
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
)

# Configure Celery
celery_app.conf.update(
    task_serializer='json',
    accept_content=['json'],
    result_serializer='json',
    timezone='UTC',
    enable_utc=True,
    task_track_started=settings.CELERY_TASK_TRACK_STARTED,
    task_time_limit=settings.CELERY_TASK_TIME_LIMIT,
    task_soft_time_limit=settings.CELERY_TASK_SOFT_TIME_LIMIT,
    worker_prefetch_multiplier=settings.CELERY_WORKER_PREFETCH_MULTIPLIER,
    worker_max_tasks_per_child=settings.CELERY_WORKER_MAX_TASKS_PER_CHILD,
    # Result backend settings
    result_expires=3600,
    result_persistent=True,
    # Task execution settings
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    # Concurrency settings
    worker_max_memory_per_child=500000,  # 500MB
    broker_connection_retry_on_startup=True,
    broker_connection_retry=True,
    broker_connection_max_retries=10,
    broker_transport_options={
        'socket_timeout': 30,
        'socket_connect_timeout': 15,
        'retry_on_timeout': True,
        'socket_keepalive': True,
    },
    redis_socket_timeout=30,
    redis_socket_connect_timeout=15,
    redis_retry_on_timeout=True,
    # Queue routing
    task_routes={
        'tasks.crawl_site': {'queue': 'crawl'},
        'tasks.poll_sources': {'queue': 'crawl'},
    },
    task_default_queue='crawl',
    # Beat schedule — polling scheduler every 15 minutes
    beat_schedule={
        'poll-crawl-sources': {
            'task': 'tasks.poll_sources',
            'schedule': settings.CRAWL_POLL_INTERVAL_SECONDS,
        },
    },
)

# Auto-discover tasks from the services module
celery_app.autodiscover_tasks(['app.services'])
