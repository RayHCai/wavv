"""
Core configuration settings for the orchestrator service.
"""

import json

from dotenv import dotenv_values
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def get_dev_core_api_url() -> str | None:
    """
    Load CORE_API_BASE_URL from .env.development file.

    Returns the URL if found, None otherwise.
    """
    dev_env = dotenv_values('.env.development')
    return dev_env.get('CORE_API_BASE_URL')


class Settings(BaseSettings):
    """Application settings with environment variable support."""

    # API Configuration
    API_V1_STR: str = '/api/v1'
    PROJECT_NAME: str = 'Orchestrator Service'
    VERSION: str = '1.0.0'
    DESCRIPTION: str = 'Orchestrator service for document processing'

    # Environment
    ENVIRONMENT: str = 'development'  # development, staging, production
    DEBUG: bool = False

    # Server Configuration
    HOST: str = '0.0.0.0'
    PORT: int = 7000
    RELOAD: bool = False

    # CORS Configuration
    BACKEND_CORS_ORIGINS: str | list[str] = []

    @field_validator('BACKEND_CORS_ORIGINS', mode='before')
    @classmethod
    def assemble_cors_origins(cls, v: str | list[str]) -> list[str]:
        if isinstance(v, str):
            if not v or v.strip() == '':
                return []
            if not v.startswith('['):
                return [i.strip() for i in v.split(',') if i.strip()]

            return json.loads(v)
        if isinstance(v, list):
            return v
        raise ValueError(v)

    # Celery Configuration
    CELERY_BROKER_URL: str = 'redis://localhost:6379/0'
    CELERY_RESULT_BACKEND: str = 'redis://localhost:6379/0'
    CELERY_TASK_TRACK_STARTED: bool = True
    CELERY_TASK_TIME_LIMIT: int = 3600  # 1 hour max for ML tasks
    CELERY_TASK_SOFT_TIME_LIMIT: int = 3300  # 55 minutes soft limit
    CELERY_WORKER_PREFETCH_MULTIPLIER: int = 1  # For long-running tasks
    CELERY_WORKER_MAX_TASKS_PER_CHILD: int = 50  # Prevent memory leaks in ML tasks

    # External API Configuration
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: str | None = None
    CORE_API_TIMEOUT: int = 30

    # Flag to use development Core API URL (from .env.development)
    # Usage: USE_DEV_CORE_API=true python -m app.main
    USE_DEV_CORE_API: bool = False

    # Logging
    LOG_LEVEL: str = 'INFO'
    LOG_FORMAT: str = 'json'  # json or console

    # Batch PDF Processing
    PDF_BATCH_SIZE: int = 100  # Pages per batch
    PDF_LARGE_THRESHOLD: int = 100  # Trigger batching above this page count

    # Monitoring
    ENABLE_METRICS: bool = True

    # Security
    SECRET_SERVICE_KEY: str | None = None

    # AI Services
    ANTHROPIC_API_KEY: str | None = None
    VOYAGE_AI_API_KEY: str | None = None
    VOYAGE_EMBEDDING_MODEL: str = 'voyage-finance-2'

    # Chunking Parameters
    CHUNK_TARGET_TOKENS: int = 512
    CHUNK_OVERLAP_TOKENS: int = 75  # ~15% overlap (was 50/10%)
    CHUNK_MIN_CHARS: int = 200  # ~57 tokens minimum (was 100/~25 tokens)
    EXCEL_TABLE_CHUNK_TARGET_TOKENS: int = 450
    CHARS_PER_TOKEN: float = 3.5  # tuned for tax/numeric content (was 4.0)

    # Embedding Batch Configuration
    EMBEDDING_BATCH_SIZE: int = 20
    EMBEDDING_BATCH_TIME_LIMIT: int = 300  # 5 min hard limit per batch
    EMBEDDING_BATCH_SOFT_TIME_LIMIT: int = 270  # 4.5 min soft limit

    # Document Processing Batch Configuration (chord-based for large PDFs)
    DOCUMENT_BATCH_TIME_LIMIT: int = 600  # 10 min hard limit per batch task
    DOCUMENT_BATCH_SOFT_TIME_LIMIT: int = 540  # 9 min soft limit per batch task
    DOCUMENT_BATCH_STAGGER_SECONDS: float = 2.0  # Stagger between batch task launches

    # Weaviate Configuration
    WEAVIATE_URL: str = 'http://localhost:8080'
    WEAVIATE_API_KEY: str | None = None
    WEAVIATE_COLLECTION_NAME: str = 'TaxDocuments'

    # Metadata Extraction (P0)
    METADATA_EXTRACTION_MODEL: str = 'claude-haiku-4-5-20251001'
    METADATA_EXTRACTION_MAX_TOKENS: int = 500

    # Hybrid Search Parameters (P4)
    DEFAULT_HYBRID_ALPHA: float = 0.7
    EXACT_MATCH_ALPHA: float = 0.3
    FORM_QUERY_ALPHA: float = 0.5
    JURISDICTION_DOC_TYPE_ALPHA: float = 0.4
    HYBRID_SEARCH_TOP_K: int = 30
    RERANK_TOP_K: int = 10

    # Chat Response Parameters
    MAX_CONTEXT_TOKENS: int = 8000
    LLM_MAX_RESPONSE_TOKENS: int = 4000

    # Structured KV Extraction (P5)
    KV_EXTRACTION_MODEL: str = 'claude-haiku-4-5-20251001'
    KV_EXTRACTION_MAX_TOKENS: int = 8192

    # Feature Flags — set False to restore prior behavior
    ENABLE_HAIKU_FORM_DETECTION: bool = True
    ENABLE_HAIKU_CLASSIFICATION: bool = True
    ENABLE_ENHANCED_CROSS_REF: bool = True
    ENABLE_DYNAMIC_ALPHA: bool = True
    ENABLE_QUERY_ENTITY_RESOLUTION: bool = True

    # Form Detection (two-pass: regex + Haiku fallback)
    FORM_DETECTION_MODEL: str = 'claude-haiku-4-5-20251001'
    FORM_DETECTION_MAX_TOKENS: int = 512
    FORM_DETECTION_CONFIDENCE_THRESHOLD: float = 0.6

    # Structured vs Narrative Classification (Haiku fallback for ambiguous)
    CLASSIFICATION_MODEL: str = 'claude-haiku-4-5-20251001'
    CLASSIFICATION_MAX_TOKENS: int = 256

    # Dual Chunk Targets — structured gets larger chunks, narrative stays at 512
    STRUCTURED_CHUNK_TARGET_TOKENS: int = 768
    NARRATIVE_CHUNK_TARGET_TOKENS: int = 512

    # Enhanced Cross-Referencing
    CROSS_REF_SEMANTIC_SIMILARITY_THRESHOLD: float = 0.7
    CROSS_REF_DOLLAR_TOLERANCE: float = 0.01

    model_config = SettingsConfigDict(
        env_file='.env', env_file_encoding='utf-8', case_sensitive=True, extra='ignore'
    )

    def model_post_init(self, __context) -> None:
        """Override CORE_API_BASE_URL if USE_DEV_CORE_API is enabled."""
        if self.USE_DEV_CORE_API:
            dev_url = get_dev_core_api_url()
            if dev_url:
                object.__setattr__(self, 'CORE_API_BASE_URL', dev_url)


# Global settings instance
settings = Settings()
