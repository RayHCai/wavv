from typing import Any, Protocol

from pydantic import BaseModel


class ProcessingResult(BaseModel):
    """Generic result of processing a message."""

    success: bool
    message_type: str
    error: str | None = None
    details: dict[str, Any] | None = None


class MessageHandlerProtocol(Protocol):
    """
    Protocol that all message handlers must implement.

    This defines the interface for processing messages from SQS queues.
    Different handlers can implement different message processing logic
    while maintaining compatibility with the SQSConsumer.
    """

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process a message from the SQS queue.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure

        Raises:
            ValueError: For invalid message schema (will cause message deletion)
            Exception: For retryable errors (message left in queue)
        """
        ...
