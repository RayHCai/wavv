from typing import Any

import httpx
import structlog

from app.core.config import settings

logger = structlog.get_logger()


class CoreAPIClient:
    def __init__(self):
        self.base_url = settings.CORE_API_BASE_URL
        self.service_secret = settings.CORE_API_SERVICE_SECRET
        self.timeout = settings.CORE_API_TIMEOUT

    def _get_headers(self) -> dict[str, str]:
        """
        Get headers for API requests.

        Returns:
            Dictionary of headers
        """
        headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        }

        if self.service_secret:
            headers['Authorization'] = f'Bearer {self.service_secret}'

        return headers

    async def make_request(
        self,
        endpoint: str,
        method: str = 'POST',
        data: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """
        Make a request to API One.

        Args:
            endpoint: API endpoint path
            method: HTTP method (GET, POST, PUT, DELETE, etc.)
            data: Request body data
            params: Query parameters

        Returns:
            Response data as dictionary

        Raises:
            httpx.HTTPError: If request fails
        """
        url = f'{self.base_url.rstrip("/")}/{endpoint.lstrip("/")}'

        logger.info(
            'api_one_request',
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
            except httpx.HTTPError as e:
                logger.exception(
                    'api_one_request_failed',
                    error=str(e),
                    endpoint=endpoint,
                    method=method,
                )
                raise
            else:
                logger.info(
                    'api_one_response',
                    status_code=response.status_code,
                    endpoint=endpoint,
                )
                return result

    async def post(
        self,
        endpoint: str,
        data: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """
        Make a POST request to API One.

        Args:
            endpoint: API endpoint path
            data: Request body data
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'POST', data, params)

    async def get(
        self, endpoint: str, params: dict[str, str] | None = None
    ) -> dict[str, Any]:
        """
        Make a GET request to API One.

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
        data: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """
        Make a PUT request to API One.

        Args:
            endpoint: API endpoint path
            data: Request body data
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'PUT', data, params)

    async def delete(
        self, endpoint: str, params: dict[str, str] | None = None
    ) -> dict[str, Any]:
        """
        Make a DELETE request to API One.

        Args:
            endpoint: API endpoint path
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'DELETE', params=params)

    async def get_chunk(
        self,
        chunk_id: str,
        organization_id: str,
    ) -> dict[str, Any]:
        """
        Retrieve a single chunk by ID from Core API.

        Args:
            chunk_id: The chunk ID to retrieve
            organization_id: Organization ID (used as tenant)

        Returns:
            Dictionary with documentId and chunk data

        Raises:
            httpx.HTTPError: If request fails
        """
        return await self.get(
            f'/api/v1/chunks/{chunk_id}',
            params={'organizationId': organization_id},
        )

    async def patch(
        self,
        endpoint: str,
        data: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """
        Make a PATCH request to API One.

        Args:
            endpoint: API endpoint path
            data: Request body data
            params: Query parameters

        Returns:
            Response data
        """
        return await self.make_request(endpoint, 'PATCH', data, params)
