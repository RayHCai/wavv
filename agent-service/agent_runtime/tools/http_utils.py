"""Shared HTTP utilities — URL validation and retry with exponential backoff."""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

logger = logging.getLogger(__name__)

_RETRYABLE_STATUSES = (429, 500, 502, 503, 504)


def validate_url_scheme(url: str) -> str | None:
    """Return an error message if *url* lacks http/https scheme, else None."""
    if not url.startswith(('http://', 'https://')):
        return 'URL must start with http:// or https://'
    return None


def http_request_with_retry(
    method: str,
    url: str,
    *,
    max_retries: int = 2,
    backoff_base: float = 1.0,
    timeout: float = 15.0,
    retryable_statuses: tuple[int, ...] = _RETRYABLE_STATUSES,
    retry_on_timeout: bool = True,
    retry_on_connect_error: bool = False,
    client_kwargs: dict[str, Any] | None = None,
    **request_kwargs: Any,
) -> httpx.Response:
    """Execute an HTTP request with configurable retry and exponential backoff.

    Returns the successful response. Raises the last exception on exhaustion.

    Parameters
    ----------
    method : str
        HTTP method (GET, POST, etc.).
    url : str
        Target URL.
    max_retries : int
        Number of retries (total attempts = max_retries + 1).
    backoff_base : float
        Base delay in seconds; doubles each attempt.
    timeout : float
        Per-request timeout in seconds.
    retryable_statuses : tuple[int, ...]
        HTTP status codes that trigger a retry.
    retry_on_timeout : bool
        Whether to retry on timeout exceptions.
    retry_on_connect_error : bool
        Whether to retry on connection errors (SSL EOF, etc.).
    client_kwargs : dict
        Extra kwargs for httpx.Client() constructor.
    **request_kwargs :
        Passed directly to client.request() (headers, params, content, etc.).
    """
    ckwargs = client_kwargs or {}
    last_exc: Exception | None = None

    for attempt in range(max_retries + 1):
        try:
            with httpx.Client(timeout=timeout, **ckwargs) as client:
                response = client.request(method, url, **request_kwargs)
                response.raise_for_status()
                return response
        except httpx.HTTPStatusError as exc:
            last_exc = exc
            if exc.response.status_code in retryable_statuses and attempt < max_retries:
                delay = backoff_base * (2**attempt)
                logger.info(
                    'HTTP %d from %s, retrying in %.1fs (attempt %d/%d)',
                    exc.response.status_code,
                    url,
                    delay,
                    attempt + 1,
                    max_retries,
                )
                time.sleep(delay)
                continue
            raise
        except httpx.TimeoutException as exc:
            last_exc = exc
            if retry_on_timeout and attempt < max_retries:
                delay = backoff_base * (2**attempt)
                logger.info(
                    'Timeout fetching %s, retrying in %.1fs (attempt %d/%d)',
                    url,
                    delay,
                    attempt + 1,
                    max_retries,
                )
                time.sleep(delay)
                continue
            raise
        except httpx.ConnectError as exc:
            last_exc = exc
            if retry_on_connect_error and attempt < max_retries:
                delay = backoff_base * (2**attempt)
                logger.info(
                    'Connect error for %s, retrying in %.1fs (attempt %d/%d)',
                    url,
                    delay,
                    attempt + 1,
                    max_retries,
                )
                time.sleep(delay)
                continue
            raise

    # Should not reach here, but satisfy type checker
    raise last_exc  # type: ignore[misc]
