"""Phase-aware context assembly for the executor prompt.

Handles building the initial user message, truncation of old messages,
and summarization when context budget is exceeded — while retaining
raw unsummarized history searchable via the context search tool.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)


def format_resource_ids(input_context: dict[str, Any]) -> str:
    """Format resource IDs into a text block for prompt injection.

    Shared by the planner (system prompt) and executor (initial user message).
    """
    parts: list[str] = []
    for key in ('document_ids', 'task_ids', 'project_ids'):
        ids = input_context.get(key, [])
        if ids:
            label = key.replace('_', ' ').title()
            parts.append(f'{label}: {", ".join(ids)}')

    if not parts:
        return ''

    return (
        '## Context resources to resolve\n\n'
        'The following resource IDs are provided with this task. You must '
        'resolve them using the appropriate MCP tools during execution to '
        'access their content.\n\n' + '\n'.join(parts)
    )
