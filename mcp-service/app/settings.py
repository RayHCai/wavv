from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    CORE_API_BASE_URL: str = 'http://localhost:3000/api/v1'
    MCP_PORT: int = 8000

    # Service-to-service secret for calling service-auth-only core-api
    # endpoints (e.g. /retrieve). Required at runtime for the retrieve
    # tool; absence just means that one tool will error when invoked.
    CORE_API_SERVICE_SECRET: str = ''

    model_config = {'env_file': '.env', 'extra': 'ignore'}


settings = Settings()
