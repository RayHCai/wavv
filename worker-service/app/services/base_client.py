"""
Base HTTP client for external API communication.
"""

import asyncio
from typing import Any

import httpx
import structlog

logger = structlog.get_logger()


class BaseAPIClient:
    """Base async HTTP client with persistent connection pooling."""

    def __init__(self, base_url: str, timeout: int, client_name: str):
        self.base_url = base_url
        self.timeout = timeout
        self._client_name = client_name
        self._client: httpx.AsyncClient | None = None
        self._client_loop: asyncio.AbstractEventLoop | None = None

    def _get_headers(self) -> dict[str, str]:
        """Get headers for API requests. Override in subclasses for auth."""
        return {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        }

    def _get_client(self) -> httpx.AsyncClient:
        """Return the persistent httpx client, creating it on first use.

        Recreates the client if the running event loop has changed (e.g. after
        a fork or if asyncio.run() was used), since the old transport sockets
        are bound to the previous loop and would raise 'Event loop is closed'.
        """
        current_loop = asyncio.get_running_loop()
        stale = (
            self._client is None
            or self._client.is_closed
            or self._client_loop is not current_loop
        )
        if stale:
            self._client = httpx.AsyncClient(
                timeout=self.timeout,
                limits=httpx.Limits(
                    max_connections=20,
                    max_keepalive_connections=10,
                    keepalive_expiry=30,
                ),
            )
            self._client_loop = current_loop
        return self._client

    async def close(self) -> None:
        """Close the underlying HTTP client and release connections."""
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    def _handle_error(self, e: httpx.HTTPError, _endpoint: str, _method: str) -> None:
        """Handle request errors. Override in subclasses for custom error wrapping."""
        raise e

    async def make_request(
        self,
        endpoint: str,
        method: str = 'POST',
        data: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Make an HTTP request."""
        url = f'{self.base_url.rstrip("/")}/{endpoint.lstrip("/")}'

        logger.info(
            '%s_request',
            self._client_name,
            method=method,
            endpoint=endpoint,
            url=url,
        )

        client = self._get_client()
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
            self._handle_error(e, endpoint, method)
            raise
        else:
            logger.info(
                '%s_response',
                self._client_name,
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
        """Make a POST request."""
        return await self.make_request(endpoint, 'POST', data, params)

    async def get(
        self, endpoint: str, params: dict[str, str] | None = None
    ) -> dict[str, Any]:
        """Make a GET request."""
        return await self.make_request(endpoint, 'GET', params=params)

    async def put(
        self,
        endpoint: str,
        data: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Make a PUT request."""
        return await self.make_request(endpoint, 'PUT', data, params)

    async def delete(
        self, endpoint: str, params: dict[str, str] | None = None
    ) -> dict[str, Any]:
        """Make a DELETE request."""
        return await self.make_request(endpoint, 'DELETE', params=params)

    async def patch(
        self,
        endpoint: str,
        data: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Make a PATCH request."""
        return await self.make_request(endpoint, 'PATCH', data, params)
