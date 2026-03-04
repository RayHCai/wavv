from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    CORE_API_BASE_URL: str = 'http://localhost:3000/api/v1'
    CORE_API_SERVICE_SECRET: str = ''

    model_config = {'env_file': '.env', 'extra': 'ignore'}


settings = Settings()
