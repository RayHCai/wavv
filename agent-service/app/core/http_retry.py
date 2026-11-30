"""Shared HTTP retry with exponential backoff.

Consolidates the retry logic previously duplicated across
``http_utils.http_request_with_retry``, ``core_api_client._request_with_retry``,
and ``mcp_client._rpc``.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

import httpx

from app.core.constants import (
    DEFAULT_RETRY_INITIAL_DELAY,
    DEFAULT_RETRY_MAX_DELAY,
    DEFAULT_RETRY_MAX_RETRIES,
    DEFAULT_RETRYABLE_STATUSES,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RetryConfig:
    """Immutable retry configuration."""

    max_retries: int = DEFAULT_RETRY_MAX_RETRIES
    initial_delay: float = DEFAULT_RETRY_INITIAL_DELAY
    max_delay: float = DEFAULT_RETRY_MAX_DELAY
    retryable_statuses: tuple[int, ...] = field(
        default=DEFAULT_RETRYABLE_STATUSES,
    )
    retry_on_timeout: bool = True
    retry_on_connect_error: bool = False


def _backoff_delay(attempt: int, config: RetryConfig) -> float:
    """Compute the capped exponential backoff delay for *attempt*."""
    return min(config.initial_delay * (2**attempt), config.max_delay)


def request_with_retry(
    method: str,
    url: str,
    *,
    config: RetryConfig | None = None,
    client: httpx.Client | None = None,
    timeout: float | None = None,
    **request_kwargs: object,
) -> httpx.Response:
    """Execute an HTTP request with configurable retry and exponential backoff.

    Parameters
    ----------
    method:
        HTTP method (GET, POST, etc.).
    url:
        Target URL.
    config:
        Retry configuration.  Uses sensible defaults if ``None``.
    client:
        Optional pre-existing ``httpx.Client`` (e.g. for connection pooling).
        When ``None`` a temporary client is created per attempt.
    timeout:
        Per-request timeout in seconds.  When *client* is provided and
        *timeout* is ``None``, the client's default timeout is used.
    **request_kwargs:
        Passed directly to ``client.request()`` (headers, json, params, …).

    Returns
    -------
    httpx.Response
        The successful response.

    Raises
    ------
    httpx.HTTPStatusError | httpx.TimeoutException | httpx.ConnectError
        The last exception after all retries are exhausted.
    """
    cfg = config or RetryConfig()
    last_exc: Exception | None = None

    for attempt in range(cfg.max_retries + 1):
        try:
            if client is not None:
                kw = dict(request_kwargs)
                if timeout is not None:
                    kw['timeout'] = timeout
                resp = client.request(method, url, **kw)
            else:
                with httpx.Client(timeout=timeout or 15.0) as tmp:
                    resp = tmp.request(method, url, **request_kwargs)

            # Check for retryable status codes
            if resp.status_code in cfg.retryable_statuses and attempt < cfg.max_retries:
                delay = _backoff_delay(attempt, cfg)
                logger.info(
                    'HTTP %d from %s, retrying in %.1fs (%d/%d)',
                    resp.status_code,
                    url,
                    delay,
                    attempt + 1,
                    cfg.max_retries,
                )
                time.sleep(delay)
                continue

            resp.raise_for_status()

        except httpx.HTTPStatusError as exc:
            last_exc = exc
            if (
                exc.response.status_code in cfg.retryable_statuses
                and attempt < cfg.max_retries
            ):
                delay = _backoff_delay(attempt, cfg)
                logger.info(
                    'HTTP %d from %s, retrying in %.1fs (%d/%d)',
                    exc.response.status_code,
                    url,
                    delay,
                    attempt + 1,
                    cfg.max_retries,
                )
                time.sleep(delay)
                continue
            raise

        except httpx.TimeoutException as exc:
            last_exc = exc
            if cfg.retry_on_timeout and attempt < cfg.max_retries:
                delay = _backoff_delay(attempt, cfg)
                logger.info(
                    'Timeout for %s, retrying in %.1fs (%d/%d)',
                    url,
                    delay,
                    attempt + 1,
                    cfg.max_retries,
                )
                time.sleep(delay)
                continue
            raise

        except httpx.ConnectError as exc:
            last_exc = exc
            if cfg.retry_on_connect_error and attempt < cfg.max_retries:
                delay = _backoff_delay(attempt, cfg)
                logger.info(
                    'Connect error for %s, retrying in %.1fs (%d/%d)',
                    url,
                    delay,
                    attempt + 1,
                    cfg.max_retries,
                )
                time.sleep(delay)
                continue
            raise

        else:
            return resp

    # Should not reach here, but satisfy type checker
    raise last_exc  # type: ignore[misc]
