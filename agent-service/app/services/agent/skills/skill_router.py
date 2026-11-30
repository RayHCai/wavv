"""LLM-based skill selection — uses Haiku to match queries to skill folders."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from app.core.constants import ModelName
from app.services.agent.llm_utils import (
    extract_tool_call,
    system_with_cache,
    traced_llm_call,
)
from app.services.agent.prompt_loader import load_prompt

if TYPE_CHECKING:
    from app.services.agent.observability import AgentTracer

logger = logging.getLogger(__name__)

_DEFAULT_SKILL_ROUTER_MODEL = ModelName.HAIKU

_SELECT_SKILLS_TOOL: dict = {
    'name': 'select_skills',
    'description': (
        'Evaluate ALL skill folders against this query. For each folder, '
        'provide a relevance score from 0.0 to 1.0. Only include folders '
        'with score > 0.0. Rank by score descending.'
    ),
    'input_schema': {
        'type': 'object',
        'properties': {
            'selected_folders': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'properties': {
                        'folder': {
                            'type': 'string',
                            'description': 'Folder name (e.g. "excel", "research", "synthesis")',
                        },
                        'confidence': {
                            'type': 'number',
                            'description': (
                                'Relevance score 0.0-1.0. '
                                '1.0 = certainly needed, 0.5 = possibly needed, '
                                '0.0 = not relevant.'
                            ),
                        },
                        'skills': {
                            'type': 'array',
                            'items': {'type': 'string'},
                            'description': (
                                'Sub-skill names to load from this folder. '
                                'Use ["ALL"] to load every sub-skill in the folder.'
                            ),
                        },
                    },
                    'required': ['folder', 'confidence', 'skills'],
                },
            },
        },
        'required': ['selected_folders'],
    },
}

_ROUTER_SYSTEM = load_prompt('skill_router')


def _select_skills_via_llm(
    context_text: str,
    catalog: str,
    *,
    router_model: str | None = None,
    tracer: AgentTracer | None = None,
    parent_span: Any | None = None,
) -> list[dict[str, Any]]:
    """Call Haiku to select relevant skills from the catalog.

    Returns a list of ``{"folder": str, "confidence": float, "skills": list[str]}``
    dicts ranked by confidence descending.  On failure, returns an empty list.
    """
    model = router_model or _DEFAULT_SKILL_ROUTER_MODEL

    user_message = f'# Query\n{context_text}\n\n# Available skills\n{catalog}'

    response = traced_llm_call(
        model=model,
        max_tokens=512,
        messages=[{'role': 'user', 'content': user_message}],
        system=system_with_cache(_ROUTER_SYSTEM),
        tools=[_SELECT_SKILLS_TOOL],
        tool_choice={'type': 'any'},
        tracer=tracer,
        trace_name='skill-lookup',
        parent_span=parent_span,
    )

    tool_input = extract_tool_call(response, 'select_skills')
    if tool_input is not None:
        return tool_input.get('selected_folders', [])

    return []
