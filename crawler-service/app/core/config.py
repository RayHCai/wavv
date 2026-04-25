"""
Core configuration settings for the crawler service.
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
    PROJECT_NAME: str = 'Crawler Service'
    VERSION: str = '1.0.0'
    DESCRIPTION: str = 'Crawler service for web scraping and content discovery'

    # Environment
    ENVIRONMENT: str = 'development'  # development, staging, production

    # Server Configuration
    HOST: str = '0.0.0.0'
    PORT: int = 7100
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
    CELERY_BROKER_URL: str = 'redis://localhost:6379/1'
    CELERY_RESULT_BACKEND: str = 'redis://localhost:6379/1'
    CELERY_TASK_TRACK_STARTED: bool = True
    CELERY_TASK_TIME_LIMIT: int = 1800  # 30 min max for crawl tasks
    CELERY_TASK_SOFT_TIME_LIMIT: int = 1500  # 25 min soft limit
    CELERY_WORKER_PREFETCH_MULTIPLIER: int = 1
    CELERY_WORKER_MAX_TASKS_PER_CHILD: int = 50

    # Celery Beat — polling scheduler interval (seconds)
    CRAWL_POLL_INTERVAL_SECONDS: int = 900  # 15 minutes

    # External API Configuration
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: str | None = None
    CORE_API_TIMEOUT: int = 30

    # Anthropic (LLM fallback classifier)
    ANTHROPIC_API_KEY: str = ''

    # Langfuse (LLM observability)
    LANGFUSE_PUBLIC_KEY: str = ''
    LANGFUSE_SECRET_KEY: str = ''
    LANGFUSE_HOST: str = 'https://cloud.langfuse.com'

    # Flag to use development Core API URL (from .env.development)
    USE_DEV_CORE_API: bool = False

    # Logging
    LOG_LEVEL: str = 'INFO'
    LOG_FORMAT: str = 'json'  # json or console

    # Monitoring
    ENABLE_METRICS: bool = True

    # Security
    SECRET_SERVICE_KEY: str | None = None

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
