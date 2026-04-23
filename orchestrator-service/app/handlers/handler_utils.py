"""Shared utility functions and base handler for message handlers."""

from __future__ import annotations

from typing import Any, TypeVar

import httpx
import structlog
from pydantic import BaseModel

from app.core.constants import HTTP_NOT_FOUND
from app.core.exceptions import CoreAPIError, WorkerServiceError
from app.handlers.protocol import ProcessingResult
from app.schemas.base import WorkerDocumentMessage
from app.services.core_api_client import CoreAPIClient
from app.services.worker_service_client import WorkerServiceClient

logger = structlog.get_logger()

T = TypeVar('T', bound=WorkerDocumentMessage)


def is_successful_response(response: dict[str, Any]) -> bool:
    """Check if a Core API response indicates success with data."""
    return bool(response.get('success') and response.get('data'))


def extract_message[M: BaseModel](
    message_body: dict[str, Any],
    message_class: type[M],
    label: str,
) -> M:
    """
    Extract and validate a typed message from an SQS message body.

    The message payload may be nested under a 'data' key or at the top level.
    On validation failure, raises ValueError (which signals the SQS consumer
    to delete the message rather than retry).

    Args:
        message_body: Raw SQS message body dict
        message_class: Pydantic model class to validate against
        label: Human-readable label for error messages (e.g., 'deletion', 'reembed')

    Returns:
        Validated instance of message_class

    Raises:
        ValueError: If message_body cannot be validated against message_class
    """
    try:
        message_data = message_body.get('data', message_body)
        return message_class(**message_data)
    except Exception as e:
        event = f'invalid_{label}_message'
        logger.exception(event, error=str(e))
        msg = f'Invalid {label} message: {e!s}'
        raise ValueError(msg) from e


def _validate_worker_response(
    response: dict[str, Any],
    operation: str,
) -> None:
    """
    Validate that a worker service response contains a task_id.

    Raises:
        WorkerServiceError: If response does not contain 'task_id'
    """
    if not response.get('task_id'):
        raise WorkerServiceError(
            message=f'Worker service {operation} request failed',
            response=response,
        )


class WorkerForwardHandler:
    """
    Generic handler that parses an SQS message and POSTs it to a worker endpoint.

    Consolidates the identical extract → build payload → POST → validate pattern
    used by reembed and reprocess handlers.
    """

    def __init__(
        self,
        *,
        schema: type[T],
        endpoint: str,
        label: str,
        message_type: str,
        operation: str,
        extra_payload: dict[str, Any] | None = None,
    ):
        self.schema = schema
        self.endpoint = endpoint
        self.label = label
        self.message_type = message_type
        self.operation = operation
        self.extra_payload = extra_payload or {}
        self.worker_client = WorkerServiceClient()
        self.core_api_client = CoreAPIClient()

        # Pre-compute log event names to avoid f-strings in logger calls (G004)
        self._event_processing = f'processing_{label}_request'
        self._event_sent = f'{label}_request_sent_to_worker'
        self._event_worker_error = f'{label}_worker_service_error'
        self._event_handler_error = f'{label}_handler_error'

    async def _document_exists(self, document_id: str) -> bool:
        """Check whether a document exists in the database via Core API."""
        try:
            response = await self.core_api_client.get(
                endpoint=f'/api/v1/documents/{document_id}',
            )
            return is_successful_response(response)
        except httpx.HTTPStatusError as e:
            if e.response.status_code == HTTP_NOT_FOUND:
                return False
            raise CoreAPIError(
                message='Core API document lookup failed',
                response={'status_code': e.response.status_code},
            ) from e

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        message = extract_message(message_body, self.schema, self.label)

        logger.info(
            self._event_processing,
            **{k: v for k, v in message.model_dump().items() if v is not None},
        )

        if not await self._document_exists(message.document_id):
            logger.warning(
                '%s_document_not_found',
                self.label,
                document_id=message.document_id,
            )
            return ProcessingResult(
                success=True,
                message_type=self.message_type,
                details={
                    'document_id': message.document_id,
                    'skipped': True,
                    'reason': 'document_not_found',
                },
            )

        try:
            payload = {**message.model_dump(exclude_none=True), **self.extra_payload}

            response = await self.worker_client.post(self.endpoint, data=payload)
            _validate_worker_response(response, self.operation)

            logger.info(
                self._event_sent,
                document_id=message.document_id,
                response=response,
            )

            return ProcessingResult(
                success=True,
                message_type=self.message_type,
                details={
                    'document_id': message.document_id,
                    'document_key': message.document_key,
                    'worker_response': response,
                },
            )

        except WorkerServiceError as e:
            logger.exception(
                self._event_worker_error,
                document_id=message.document_id,
                error=str(e),
            )
            raise

        except Exception as e:
            logger.exception(
                self._event_handler_error,
                document_id=message.document_id,
                error=str(e),
            )
            raise
