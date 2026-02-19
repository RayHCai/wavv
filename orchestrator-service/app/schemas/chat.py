"""
Pydantic schemas for chat message events from SQS.
"""
from datetime import datetime

from pydantic import BaseModel, Field


class ChatMessage(BaseModel):
    """
    Message schema for chat message events.
    Published to SQS when a user sends a chat message.
    """

    chat_id: str = Field(..., alias='chatId', description='Unique chat message ID')
    user_id: str = Field(
        ..., alias='userId', description='User ID who sent the message'
    )
    message: str = Field(..., description='Chat message content')
    organization_id: str = Field(
        ...,
        alias='organizationId',
        description='Organization ID for the chat',
    )
    created_at: datetime = Field(
        ..., alias='createdAt', description='Timestamp when chat was created'
    )
    external_search_enabled: bool = Field(
        False,
        alias='externalSearchEnabled',
        description='Whether external search is enabled for this chat',
    )

    class Config:
        populate_by_name = True
