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
    PORT: int = 8000
    RELOAD: bool = False

    # CORS Configuration
    BACKEND_CORS_ORIGINS: List[str] = []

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

    # AWS Configuration
    AWS_REGION: str = 'us-east-2'
    AWS_ACCESS_KEY_ID: Optional[str] = None
    AWS_SECRET_ACCESS_KEY: Optional[str] = None

    # SQS Configuration
    SQS_QUEUE_URL: str = ''
    SQS_MAX_MESSAGES: int = 10
    SQS_WAIT_TIME_SECONDS: int = 20
    SQS_VISIBILITY_TIMEOUT: int = 30
    SQS_POLLING_ENABLED: bool = True

    # External API Configuration
    CORE_API_BASE_URL: str = ''
    CORE_API_SERVICE_SECRET: Optional[str] = None
    CORE_API_TIMEOUT: int = 30

    WORKER_SERVICE_BASE_URL: str = ''
    WORKER_SERVICE_SECRET: Optional[str] = None
    WORKER_SERVICE_TIMEOUT: int = 30

    # Logging
    LOG_LEVEL: str = 'INFO'
    LOG_FORMAT: str = 'json'  # json or console

    # Monitoring
    ENABLE_METRICS: bool = True

    model_config = SettingsConfigDict(
        env_file='.env', env_file_encoding='utf-8', case_sensitive=True, extra='ignore'
    )


# Global settings instance
settings = Settings()


def get_settings() -> Settings:
    """Dependency for retrieving settings."""
    return settings
