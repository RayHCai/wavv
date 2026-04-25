"""Shared HTTP utilities — URL validation, error handling, and retry."""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

logger = logging.getLogger(__name__)

_RETRYABLE_STATUSES = (429, 500, 502, 503, 504)


# ---------------------------------------------------------------------------
# URL validation
# ---------------------------------------------------------------------------


def validate_url_scheme(url: str) -> str | None:
    """Return an error message if *url* lacks http/https scheme, else None."""
    if not url.startswith(('http://', 'https://')):
        return 'URL must start with http:// or https://'
    return None


def validate_url_or_error(url: str) -> dict[str, str] | None:
    """Return ``{'error': ...}`` if *url* is invalid, else ``None``.

    Thin wrapper around :func:`validate_url_scheme` that handles the
    common pattern of returning an error dict on failure.
    """
    err = validate_url_scheme(url)
    if err:
        return {'error': err}
    return None


# ---------------------------------------------------------------------------
# Exception handling
# ---------------------------------------------------------------------------


def handle_http_error(
    exc: Exception,
    *,
    context: str = 'HTTP request',
    timeout_val: int | float | None = None,
) -> str:
    """Convert httpx exceptions to a human-readable error string.

    Consolidates the repeated exception handling in http_tool, web_fetch,
    and web_search.
    """
    if isinstance(exc, httpx.HTTPStatusError):
        return f'{context} error: HTTP {exc.response.status_code}'
    if isinstance(exc, httpx.TimeoutException):
        suffix = f' after {timeout_val}s' if timeout_val is not None else ''
        return f'{context} timed out{suffix}'
    if isinstance(exc, httpx.ConnectError):
        return f'Connection failed: {exc}'
    logger.warning('%s failed: %s', context, exc, exc_info=True)
    return f'{context} failed: {exc}'


# ---------------------------------------------------------------------------
# Clamp helper
# ---------------------------------------------------------------------------


def clamp(value: int | float, lo: int | float, hi: int | float) -> int | float:
    """Clamp *value* between *lo* and *hi* (inclusive)."""
    return min(max(value, lo), hi)


# ---------------------------------------------------------------------------
# Circuit breaker
# ---------------------------------------------------------------------------


class CircuitBreaker:
    """Simple consecutive-failure circuit breaker.

    After *threshold* consecutive failures the breaker opens and
    :meth:`is_open` returns ``True``.  A single :meth:`record_success`
    resets the counter and closes the breaker.
    """

    def __init__(self, threshold: int = 3) -> None:
        self.threshold = threshold
        self.consecutive_failures: int = 0
        self.open: bool = False

    @property
    def is_open(self) -> bool:
        return self.open

    def record_success(self) -> None:
        self.consecutive_failures = 0
        self.open = False

    def record_failure(self) -> None:
        self.consecutive_failures += 1
        if self.consecutive_failures >= self.threshold:
            self.open = True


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
