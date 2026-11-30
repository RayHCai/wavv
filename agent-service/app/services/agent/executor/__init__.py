"""Executor package — autonomous tool-loop execution.

Re-exports :func:`execute` so that ``from app.services.agent import executor``
followed by ``executor.execute(...)`` continues to work after the package split.
"""

from app.services.agent.executor.core import execute
from app.services.agent.executor.types import ExecutionContext, ExecutionState

__all__ = ['ExecutionContext', 'ExecutionState', 'execute']
