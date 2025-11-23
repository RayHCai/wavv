"""
Client service for external API Two.
"""
from contextlib import suppress
from typing import Any, Dict, Optional

import httpx
import structlog

from app.core.config import settings
from app.core.exceptions import WorkerServiceError

logger = structlog.get_logger()


class WorkerServiceClient:
    """Client for interacting with external API Two."""

    def __init__(self):
        """Initialize API Two client."""
        self.base_url = settings.WORKER_SERVICE_BASE_URL
        self.api_key = settings.WORKER_SERVICE_SECRET
        self.timeout = settings.WORKER_SERVICE_TIMEOUT

    def _get_headers(self) -> Dict[str, str]:
        """
        Get headers for API requests.

        Returns:
            Dictionary of headers
        """
        headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        }
        if self.api_key:
            headers['X-Service-Secret'] = self.api_key
        return headers

    async def make_request(
        self,
        endpoint: str,
        method: str = 'POST',
        data: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Make a request to API Two.

        Args:
            endpoint: API endpoint path
            method: HTTP method (GET, POST, PUT, DELETE, etc.)
            data: Request body data
            params: Query parameters

        Returns:
            Response data as dictionary

        Raises:
            WorkerServiceError: If request fails
        """
        url = f"{self.base_url.rstrip('/')}/{endpoint.lstrip('/')}"

        logger.info(
            'worker_service_request',
            method=method,
            endpoint=endpoint,
            url=url,
        )

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            try:
                response = await client.request(
                    method=method.upper(),
                    url=url,
                    json=data,
                    params=params,
                    headers=self._get_headers(),
                )
                response.raise_for_status()

                result = response.json()
            except httpx.HTTPStatusError as e:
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
            except httpx.HTTPError as e:
                logger.exception(
                    'worker_service_request_failed',
                    error=str(e),
                    endpoint=endpoint,
                    method=method,
                )
                raise WorkerServiceError(
                    message=f'Worker Service request failed: {e!s}',
                ) from e
            else:
                logger.info(
                    'worker_service_response',
                    status_code=response.status_code,
                    endpoint=endpoint,
                )
                return result

    async def post(
        self,
        endpoint: str,
        data: Dict[str, Any],
        params: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Make a POST request to API Two.

        Args:
            endpoint: API endpoint path
            data: Request body data
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'POST', data, params)

    async def get(
        self, endpoint: str, params: Optional[Dict[str, str]] = None
    ) -> Dict[str, Any]:
        """
        Make a GET request to API Two.

        Args:
            endpoint: API endpoint path
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'GET', params=params)

    async def put(
        self,
        endpoint: str,
        data: Dict[str, Any],
        params: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Make a PUT request to API Two.

        Args:
            endpoint: API endpoint path
            data: Request body data
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'PUT', data, params)

    async def delete(
        self, endpoint: str, params: Optional[Dict[str, str]] = None
    ) -> Dict[str, Any]:
        """
        Make a DELETE request to API Two.

        Args:
            endpoint: API endpoint path
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'DELETE', params=params)
