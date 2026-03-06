from typing import Any


class CoreAPIError(Exception):
    def __init__(
        self,
        message: str,
        response: dict[str, Any] | None = None,
        status_code: int | None = None,
    ):
        """
        Initialize the CoreAPIException.

        Args:
            message: Human-readable error message
            response: The response data from the Core API
            status_code: Optional HTTP status code
        """
        self.message = message
        self.response = response or {}
        self.status_code = status_code
        super().__init__(self.message)

    def __str__(self) -> str:
        """Return a string representation of the exception."""
        if self.status_code:
            return f'{self.message} (Status: {self.status_code})'
        return self.message

    def __repr__(self) -> str:
        """Return a detailed representation of the exception."""
        return (
            f'CoreAPIException(message={self.message!r}, '
            f'response={self.response!r}, '
            f'status_code={self.status_code!r})'
        )


class WorkerServiceError(Exception):
    def __init__(
        self,
        message: str,
        response: dict[str, Any] | None = None,
        status_code: int | None = None,
    ):
        """
        Initialize the WorkerServiceError.

        Args:
            message: Human-readable error message
            response: The response data from the Worker Service
            status_code: Optional HTTP status code
        """
        self.message = message
        self.response = response or {}
        self.status_code = status_code
        super().__init__(self.message)

    def __str__(self) -> str:
        """Return a string representation of the exception."""
        if self.status_code:
            return f'{self.message} (Status: {self.status_code})'
        return self.message

    def __repr__(self) -> str:
        """Return a detailed representation of the exception."""
        return (
            f'WorkerServiceError(message={self.message!r}, '
            f'response={self.response!r}, '
            f'status_code={self.status_code!r})'
        )
