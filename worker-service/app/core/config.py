"""
Core configuration settings for the orchestrator service.
"""
import json
from typing import List, Optional, Union

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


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
    BACKEND_CORS_ORIGINS: Union[str, List[str]] = []

    @field_validator('BACKEND_CORS_ORIGINS', mode='before')
    @classmethod
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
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
    CELERY_WORKER_MAX_TASKS_PER_CHILD: int = 10  # Prevent memory leaks in ML tasks

    # External API Configuration
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: Optional[str] = None
    CORE_API_TIMEOUT: int = 30

    # Logging
    LOG_LEVEL: str = 'INFO'
    LOG_FORMAT: str = 'json'  # json or console

    # Monitoring
    ENABLE_METRICS: bool = True

    # Security
    SECRET_SERVICE_KEY: Optional[str] = None

    OPENAI_API_KEY: str = 'key'

    model_config = SettingsConfigDict(
        env_file='.env', env_file_encoding='utf-8', case_sensitive=True, extra='ignore'
    )


# Global settings instance
settings = Settings()


def get_settings() -> Settings:
    """Dependency for retrieving settings."""
    return settings
