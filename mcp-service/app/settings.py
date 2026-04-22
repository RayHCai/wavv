from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    CORE_API_BASE_URL: str = 'http://localhost:3000/api/v1'
    MCP_PORT: int = 8000
    # Hosts allowed by the MCP DNS-rebinding protection middleware.
    # Override via MCP_ALLOWED_HOSTS env var (JSON array) when deploying
    # behind a reverse proxy or on a custom domain.
    MCP_ALLOWED_HOSTS: list[str] = [
        '127.0.0.1:*',
        'localhost:*',
        '[::1]:*',
        'host.docker.internal:*',
        # Railway private-network and public hostnames
        '*.up.railway.app',
        '*.railway.internal',
    ]

    model_config = {'env_file': '.env', 'extra': 'ignore'}


settings = Settings()
