import httpx
import structlog

from app.core.config import settings
from app.services.base_client import BaseAPIClient

logger = structlog.get_logger()

_instance: 'CoreAPIClient | None' = None


class CoreAPIClient(BaseAPIClient):
    def __init__(self):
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


def get_core_api_client() -> CoreAPIClient:
    """Return a module-level CoreAPIClient singleton.

    The client is stateless (no persistent connection pool) so sharing
    a single instance avoids redundant object construction without
    affecting thread safety — each ``make_request`` call creates its
    own ``httpx.AsyncClient`` context.
    """
    global _instance  # noqa: PLW0603
    if _instance is None:
        _instance = CoreAPIClient()
    return _instance
