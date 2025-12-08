"""
Protocol definition for message handlers.
Handlers must implement this protocol to be compatible with SQSConsumer.
"""
from typing import Any, Dict, Optional, Protocol

from pydantic import BaseModel


class ProcessingResult(BaseModel):
    """Generic result of processing a message."""

    success: bool
    message_type: str
    error: Optional[str] = None
    details: Optional[Dict[str, Any]] = None


class MessageHandlerProtocol(Protocol):
    """
    Protocol that all message handlers must implement.

    This defines the interface for processing messages from SQS queues.
    Different handlers can implement different message processing logic
    while maintaining compatibility with the SQSConsumer.
    """

    async def handle_message(self, message_body: Dict[str, Any]) -> ProcessingResult:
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
