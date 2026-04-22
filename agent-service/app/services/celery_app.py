from __future__ import annotations

from celery import Celery

from app.core.config import settings

celery_app = Celery(
    'agent_service',
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
)

celery_app.conf.update(
    task_serializer='json',
    accept_content=['json'],
    result_serializer='json',
    timezone='UTC',
    enable_utc=True,
    # Visibility
    task_track_started=True,
    # Time limits (30-minute agent runs)
    task_time_limit=settings.CELERY_TASK_TIME_LIMIT,
    task_soft_time_limit=settings.CELERY_TASK_SOFT_TIME_LIMIT,
    # Reliability — ack only after task completes; re-queue if worker dies
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    # One task at a time per worker slot (prevents queuing of long-running tasks)
    worker_prefetch_multiplier=1,
    # Result retention
    result_expires=3600,
    result_persistent=True,
    # Broker resilience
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
    task_routes={'tasks.run_agent': {'queue': 'agents'}},
    task_default_queue='agents',
)

celery_app.autodiscover_tasks(['app.services'])
