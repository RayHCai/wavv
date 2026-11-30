import httpx
import structlog

from app.core.config import settings
from app.services.base_client import BaseAPIClient

logger = structlog.get_logger()


class CoreAPIClient(BaseAPIClient):
    def __init__(self):
        if not settings.CORE_API_BASE_URL:
            msg = 'CORE_API_BASE_URL is not configured. Set the CORE_API_BASE_URL environment variable.'
            raise ValueError(msg)
        if not settings.CORE_API_SERVICE_SECRET:
            msg = 'CORE_API_SERVICE_SECRET is not configured. Set the CORE_API_SERVICE_SECRET environment variable.'
            raise ValueError(msg)
        super().__init__(
            base_url=settings.CORE_API_BASE_URL,
            timeout=settings.CORE_API_TIMEOUT,
            client_name='core_api',
        )
        self.service_secret = settings.CORE_API_SERVICE_SECRET

    def _get_headers(self) -> dict[str, str]:
        headers = super()._get_headers()
        if self.service_secret:
            headers['Authorization'] = f'Bearer {self.service_secret}'
        return headers

    def _handle_error(self, e: httpx.HTTPError, endpoint: str, method: str) -> None:
        logger.exception(
            'core_api_request_failed',
            error=str(e),
            endpoint=endpoint,
            method=method,
        )
        raise e

    async def get_or_none(
        self,
        endpoint: str,
        params: dict[str, str] | None = None,
    ) -> dict | None:
        """
        GET that returns the ``data`` field on success, or ``None`` on 404.

        Unlike :meth:`get`, a 404 response is **not** treated as an error —
        it simply means the resource does not exist.
        """
        url = f'{self.base_url.rstrip("/")}/{endpoint.lstrip("/")}'

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            response = await client.get(url, params=params, headers=self._get_headers())

            if response.status_code == 404:
                return None

            response.raise_for_status()
            return response.json().get('data')
