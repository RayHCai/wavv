"""
Pydantic schemas for chat message events from SQS.
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, Field


class ChatMessage(BaseModel):
    """
    Message schema for chat message events.
    Published to SQS when a user or agent sends a chat message.
    """

    message_id: str = Field(
        ..., alias='messageId', description='Unique chat message ID'
    )
    conversation_id: str = Field(
        ..., alias='conversationId', description='Conversation ID'
    )
    user_id: Optional[str] = Field(
        None,
        alias='userId',
        description='User ID who sent the message (None for agent-initiated chats)',
    )
    agent_task_id: Optional[str] = Field(
        None,
        alias='agentTaskId',
        description='Agent task ID (set for agent-initiated chats)',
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
