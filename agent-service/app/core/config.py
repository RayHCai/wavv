from __future__ import annotations

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Server
    HOST: str = '0.0.0.0'
    PORT: int = 8000
    ENVIRONMENT: str = 'development'
    PROJECT_NAME: str = 'Wavv Agent Service'

    # Celery
    CELERY_BROKER_URL: str = 'redis://localhost:6379/0'
    CELERY_RESULT_BACKEND: str = 'redis://localhost:6379/0'
    CELERY_TASK_TIME_LIMIT: int = 35 * 60  # 35 min hard kill
    CELERY_TASK_SOFT_TIME_LIMIT: int = 30 * 60  # 30 min graceful shutdown

    # Core API
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: str = ''  # used by agent callbacks to core-api
    CORE_API_TIMEOUT: int = 60

    # Inbound auth — callers (core-api) must present this secret
    SERVICE_SECRET: str = ''

    # Agent / LLM
    ANTHROPIC_API_KEY: str = ''
    MCP_SERVER_URL: str = ''

    # Observability
    LANGFUSE_PUBLIC_KEY: str = ''
    LANGFUSE_SECRET_KEY: str = ''
    LANGFUSE_HOST: str = 'https://us.cloud.langfuse.com'
    ENABLE_METRICS: bool = True

    model_config = SettingsConfigDict(
        env_file='.env',
        env_file_encoding='utf-8',
        case_sensitive=True,
        extra='ignore',
    )


settings = Settings()
