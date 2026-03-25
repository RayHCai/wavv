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
        'Spawn a sub-agent to handle a specific sub-task. '
        'The sub-agent will dynamically discover which skills it needs '
        'based on the goal description. '
        'Use when a step requires a distinctly different specialization '
        '(e.g. data analysis vs. letter drafting). '
        'Do not spawn sub-agents for simple sequential steps.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['goal'],
        'properties': {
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


def spawn_sub_agent(
    parent_task: TaskRequest,
    *,
    goal: str,
    inputs: list[Any] | None = None,
) -> dict:
    """
    Spawn a sub-agent that dynamically discovers its own skills.

    Each sub-agent:
    - Gets skills selected dynamically by the LLM router based on its goal.
    - Inherits the parent task's organization_id and auth_token scope.
    - Returns its output as a structured dict with ``type: "sub_agent_result"``
      that gets appended to the parent task's reasoning_steps.

    Parameters
    ----------
    parent_task:
        The originating TaskRequest (provides auth + tool constraints).
    goal:
        What this sub-agent needs to produce.
    inputs:
        Document IDs or data objects scoped from the parent task context.
    """
    from agent_runtime.lifecycle import run_task

    sub_task = TaskRequest(
        agent_task_id=parent_task.agent_task_id,
        auth_token=parent_task.auth_token,
        allowed_tools=parent_task.allowed_tools,
        input_context={
            **parent_task.input_context,
            'task_description': goal,
            'scoped_inputs': inputs or [],
            'is_sub_agent': True,
            'parent_task_id': parent_task.task_id,
        },
    )

    logger.info(
        'Spawning sub-agent for parent=%s goal=%s',
        parent_task.task_id,
        goal[:120],
    )

    result: TaskResult = run_task(sub_task)

    return {
        'type': 'sub_agent_result',
        'goal': goal,
        'success': result.status == TaskStatus.COMPLETED,
        'output': result.output,
        'error': result.error,
    }


async def async_spawn_sub_agent(
    parent_task: TaskRequest,
    *,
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
        goal=goal,
        inputs=inputs,
    )

    # Attach the partition so the caller can merge it
    if sub_ledger is not None:
        result['_ledger_partition'] = sub_ledger

    return result
