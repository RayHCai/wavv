"""
Client for Worker Service communication.
"""

from contextlib import suppress

import httpx
import structlog

from app.core.config import settings
from app.core.exceptions import WorkerServiceError
from app.services.base_client import BaseAPIClient

logger = structlog.get_logger()


class WorkerServiceClient(BaseAPIClient):
    """Client for interacting with the Worker Service."""

    def __init__(self):
        super().__init__(
            base_url=settings.WORKER_SERVICE_BASE_URL,
            timeout=settings.WORKER_SERVICE_TIMEOUT,
            client_name='worker_service',
        )
        self.api_key = settings.WORKER_SERVICE_SECRET

    def _get_headers(self) -> dict[str, str]:
        headers = super()._get_headers()
        if self.api_key:
            headers['X-Service-Secret'] = self.api_key
        return headers

    def _handle_error(self, e: httpx.HTTPError, endpoint: str, method: str) -> None:
        if isinstance(e, httpx.HTTPStatusError):
            logger.exception(
                'worker_service_request_failed',
                error=str(e),
                endpoint=endpoint,
                method=method,
                status_code=e.response.status_code,
            )
            response_data = {}
            with suppress(Exception):
                response_data = e.response.json()

            raise WorkerServiceError(
                message=f'Worker Service request failed: {e!s}',
                response=response_data,
                status_code=e.response.status_code,
            ) from e

        logger.exception(
            'worker_service_request_failed',
            error=str(e),
            endpoint=endpoint,
            method=method,
        )
        raise WorkerServiceError(
            message=f'Worker Service request failed: {e!s}',
        ) from e
