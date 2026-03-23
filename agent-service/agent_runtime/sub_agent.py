from __future__ import annotations

import asyncio
import logging
from typing import Any

from shared.constants import TaskStatus
from shared.types import EvidenceLedger, TaskRequest, TaskResult

logger = logging.getLogger(__name__)

# Anthropic tool schema exposed to the LLM during step execution.
TOOL_SCHEMA: dict = {
    'name': 'spawn_sub_agent',
    'description': (
        'Spawn a sub-agent with a scoped role to handle a specific sub-task. '
        'Use when a step requires a distinctly different role (e.g. analysis '
        'vs. drafting). Do not spawn sub-agents for simple sequential steps.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['system_prompt_id', 'goal'],
        'properties': {
            'system_prompt_id': {
                'type': 'string',
                'enum': ['analysis', 'drafting', 'research'],
                'description': 'The role-specific prompt to use for the sub-agent.',
            },
            'goal': {
                'type': 'string',
                'description': 'What this sub-agent needs to produce.',
            },
            'inputs': {
                'type': 'array',
                'items': {},
                'description': (
                    'Document IDs or data objects scoped from the parent task context.'
                ),
            },
        },
    },
}


# Map sub-agent prompt IDs to model routing phases.
# Analysis sub-agents use the 'analyze' phase (Opus at medium+).
# Drafting sub-agents use the 'draft' phase (Sonnet always).
# Research sub-agents use the 'execute' phase (Sonnet always).
_PROMPT_ID_TO_PHASE: dict[str, str] = {
    'analysis': 'analyze',
    'drafting': 'draft',
    'research': 'execute',
}


def spawn_sub_agent(
    parent_task: TaskRequest,
    *,
    system_prompt_id: str,
    goal: str,
    inputs: list[Any] | None = None,
) -> dict:
    """
    Spawn a sub-agent with a scoped role.

    Each sub-agent:
    - Receives a role-specific system prompt looked up from TAX_PROMPT_REGISTRY.
    - Inherits the parent task's organization_id and auth_token scope.
    - Uses model routing based on the sub-agent's role and parent task complexity.
    - Returns its output as a structured dict with ``type: "sub_agent_result"``
      that gets appended to the parent task's reasoning_steps.

    Parameters
    ----------
    parent_task:
        The originating TaskRequest (provides auth + tool constraints).
    system_prompt_id:
        One of ``'analysis'``, ``'drafting'``, ``'research'``.
    goal:
        What this sub-agent needs to produce.
    inputs:
        Document IDs or data objects scoped from the parent task context.
    """
    # Avoid circular import — lifecycle imports sub_agent, sub_agent needs lifecycle
    from agent_runtime.lifecycle import get_prompt_for_role, run_task

    instructions = get_prompt_for_role(system_prompt_id)
    if not instructions:
        from agent_runtime.skills import get_role_folders

        valid_roles = list(get_role_folders().keys())
        return {
            'type': 'sub_agent_result',
            'system_prompt_id': system_prompt_id,
            'goal': goal,
            'success': False,
            'output': None,
            'error': (
                f'Unknown system_prompt_id: {system_prompt_id!r}. '
                f'Valid options: {valid_roles}'
            ),
        }

    sub_task = TaskRequest(
        agent_task_id=parent_task.agent_task_id,
        auth_token=parent_task.auth_token,
        complexity=parent_task.complexity,
        complexity_signals=parent_task.complexity_signals,
        allowed_tools=parent_task.allowed_tools,
        input_context={
            **parent_task.input_context,
            'task_description': goal,
            'scoped_inputs': inputs or [],
            'is_sub_agent': True,
            'parent_task_id': parent_task.task_id,
            'sub_agent_phase': _PROMPT_ID_TO_PHASE.get(system_prompt_id, 'execute'),
        },
        instructions_override=instructions,
    )

    logger.info(
        'Spawning sub-agent for parent=%s prompt_id=%s goal=%s',
        parent_task.task_id,
        system_prompt_id,
        goal[:120],
    )

    result: TaskResult = run_task(sub_task)

    return {
        'type': 'sub_agent_result',
        'system_prompt_id': system_prompt_id,
        'goal': goal,
        'success': result.status == TaskStatus.COMPLETED,
        'output': result.output,
        'error': result.error,
    }


async def async_spawn_sub_agent(
    parent_task: TaskRequest,
    *,
    system_prompt_id: str,
    goal: str,
    inputs: list[Any] | None = None,
    evidence_ledger: EvidenceLedger | None = None,
) -> dict:
    """Async version of :func:`spawn_sub_agent` for concurrent execution.

    Runs the synchronous ``spawn_sub_agent`` in a thread via
    :func:`asyncio.to_thread` so multiple sub-agents can execute
    concurrently.

    When *evidence_ledger* is provided, a fresh partition is created for
    the sub-agent.  The caller is responsible for merging it back after
    all concurrent sub-agents complete.
    """
    # Create an isolated ledger partition for this sub-agent
    sub_ledger = EvidenceLedger() if evidence_ledger is not None else None

    result = await asyncio.to_thread(
        spawn_sub_agent,
        parent_task,
        system_prompt_id=system_prompt_id,
        goal=goal,
        inputs=inputs,
    )

    # Attach the partition so the caller can merge it
    if sub_ledger is not None:
        result['_ledger_partition'] = sub_ledger

    return result
