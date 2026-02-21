"""
Core configuration settings for the orchestrator service.
"""
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings with environment variable support."""

    # API Configuration
    PROJECT_NAME: str = 'Orchestrator Service'
    VERSION: str = '1.0.0'
    DESCRIPTION: str = 'Orchestrator service for document processing'

    # Environment
    ENVIRONMENT: str = 'development'  # development, staging, production
    DEBUG: bool = False

    # Server Configuration
    HOST: str = '0.0.0.0'
    PORT: int = 8000
    RELOAD: bool = False

    # AWS Configuration
    AWS_REGION: str = 'us-east-2'
    AWS_ACCESS_KEY_ID: Optional[str] = None
    AWS_SECRET_ACCESS_KEY: Optional[str] = None
    AWS_ENDPOINT_URL: Optional[str] = None  # For LocalStack in development

    # SQS Configuration (S3 Events)
    S3_EVENTS_QUEUE_URL: str = ''
    SQS_MAX_MESSAGES: int = 10
    SQS_WAIT_TIME_SECONDS: int = 20
    SQS_VISIBILITY_TIMEOUT: int = 30
    SQS_POLLING_ENABLED: bool = True

    # SQS Configuration (SharePoint Sync)
    SHAREPOINT_SYNC_QUEUE_URL: str = ''
    SHAREPOINT_SYNC_QUEUE_ENABLED: bool = False

    # SQS Configuration (Chat Message)
    CHAT_MESSAGE_QUEUE_URL: str = ''
    CHAT_MESSAGE_QUEUE_ENABLED: bool = False

    # SQS Configuration (Document Re-embed)
    REEMBED_QUEUE_URL: str = ''
    REEMBED_QUEUE_ENABLED: bool = False

    # SQS Configuration (Document Re-process)
    REPROCESS_QUEUE_URL: str = ''
    REPROCESS_QUEUE_ENABLED: bool = False

    # SQS Configuration (Document Deletion)
    DELETION_QUEUE_URL: str = ''
    DELETION_QUEUE_ENABLED: bool = False

    # External API Configuration
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: Optional[str] = None
    CORE_API_TIMEOUT: int = 30

    WORKER_SERVICE_BASE_URL: str = ''
    WORKER_SERVICE_SECRET: Optional[str] = None
    WORKER_SERVICE_TIMEOUT: int = 30

    # S3 Upload Configuration
    S3_UPLOAD_BUCKET: str = ''

    # Logging
    LOG_LEVEL: str = 'INFO'
    LOG_FORMAT: str = 'json'  # json or console

    # Monitoring
    ENABLE_METRICS: bool = True

    # Redis Configuration (for distributed locking and caching)
    REDIS_URL: Optional[
        str
    ] = None  # Full Redis URL (e.g., redis://user:pass@host:port)
    REDIS_HOST: Optional[str] = None  # Fallback: hostname only
    REDIS_PORT: int = 6379
    REDIS_DB: int = 1  # Use DB 1 for orchestrator (worker-service uses DB 0 for Celery)

    model_config = SettingsConfigDict(
        env_file='.env', env_file_encoding='utf-8', case_sensitive=True, extra='ignore'
    )


# Global settings instance
settings = Settings()


def get_settings() -> Settings:
    """Dependency for retrieving settings."""
    return settings
