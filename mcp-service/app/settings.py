from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    CORE_API_BASE_URL: str = 'http://localhost:3000/api/v1'
    MCP_PORT: int = 8000

    model_config = {'env_file': '.env', 'extra': 'ignore'}


settings = Settings()
