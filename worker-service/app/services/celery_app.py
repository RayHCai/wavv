"""
Celery application configuration.
"""

import warnings

from celery import Celery

from app.core.config import settings

# Suppress torch.ao.quantization DeprecationWarnings emitted by EasyOCR internals.
# These come from easyocr/detection.py and easyocr/recognition.py calling
# torch.quantization.quantize_dynamic — not from our code.
warnings.filterwarnings(
    'ignore', category=DeprecationWarning, module=r'torch\.ao\.quantization'
)
warnings.filterwarnings('ignore', category=DeprecationWarning, module=r'easyocr\.')

# Initialize Celery app
celery_app = Celery(
    'worker_service',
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
    result_expires=3600,  # Results expire after 1 hour
    result_persistent=True,  # Persist results to backend
    # Task execution settings
    task_acks_late=True,  # Acknowledge tasks after completion (for reliability)
    task_reject_on_worker_lost=True,  # Re-queue tasks if worker dies
    # Concurrency settings for ML tasks
    worker_max_memory_per_child=500000,  # 500MB max memory per worker child (adjust for ML tasks)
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
    # Queue routing: GPU Docling processing on gpu queue, everything else on default
    task_routes={
        # Document processing: orchestrator + callbacks on default, GPU work on gpu queue
        'tasks.process_document': {'queue': 'default'},
        'tasks.process_document_gpu': {'queue': 'gpu'},
        'tasks.process_document_batch': {'queue': 'gpu'},
        'tasks.process_document_complete_callback': {'queue': 'default'},
        'tasks.process_document_chord_error_handler': {'queue': 'default'},
        # Embedding → default queue (calls VoyageAI API, no GPU needed)
        'tasks.embed_document': {'queue': 'default'},
        'tasks.embed_chunk_batch': {'queue': 'default'},
        'tasks.embedding_complete_callback': {'queue': 'default'},
        'tasks.embedding_chord_error_handler': {'queue': 'default'},
        # Chat → default queue
        'tasks.process_chat': {'queue': 'default'},
    },
    task_default_queue='default',
)

# Auto-discover tasks from the services module
celery_app.autodiscover_tasks(['app.services'])
