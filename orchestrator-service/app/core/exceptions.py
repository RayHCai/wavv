from typing import Any


class ServiceError(Exception):
    """Base exception for external service errors."""

    def __init__(
        self,
        message: str,
        response: dict[str, Any] | None = None,
        status_code: int | None = None,
    ):
        self.message = message
        self.response = response or {}
        self.status_code = status_code
        super().__init__(self.message)

    def __str__(self) -> str:
        if self.status_code:
            return f'{self.message} (Status: {self.status_code})'
        return self.message

    def __repr__(self) -> str:
        cls_name = type(self).__name__
        return (
            f'{cls_name}(message={self.message!r}, '
            f'response={self.response!r}, '
            f'status_code={self.status_code!r})'
        )


class CoreAPIError(ServiceError):
    """Exception for Core API errors."""


class WorkerServiceError(ServiceError):
    """Exception for Worker Service errors."""
