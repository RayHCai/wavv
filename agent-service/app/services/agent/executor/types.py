"""Executor type definitions — context and state dataclasses."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.schemas.types import (
    CallBudget,
    PlanOutput,
    ProgressTracker,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.observability import AgentTracer


@dataclass
class ExecutionContext:
    """Immutable execution parameters set once at the start of execute()."""

    plan: PlanOutput
    task: TaskRequest
    skill: SkillConfig
    tracer: AgentTracer
    mcp_tools: list[dict] | None = None
    call_budget: CallBudget | None = None
    download_manifest: Any | None = None
    scratch_pad: StructuredScratchPad | None = None
    workspace_dir: str | None = None
    parent_span: Any | None = None
    # Derived from plan.budget (set during init)
    max_tool_rounds: int = 25
    execution_timeout: float = 300.0
    max_mcp_calls: int = 50
    context_budget: int = 180_000
    tool_result_limit: int = 50_000
    execute_max_tokens: int = 16_384
    checkpoint_interval: int = 5
    max_sub_agents: int = 5
    # Built once
    tool_schemas: list[dict] = field(default_factory=list)
    async_get_tools: dict[str, str] = field(default_factory=dict)
    async_create_tools: set[str] = field(default_factory=set)
    static_system_blocks: list[dict] = field(default_factory=list)
    exec_model: str = ''
    deadline: float = 0.0


@dataclass
class ExecutionState:
    """Mutable state accumulated during the execution loop."""

    final_output: Any = None
    last_tool_output: Any = None
    seen_tool_calls: dict[str, Any] = field(default_factory=dict)
    mcp_calls: int = 0
    step_ledger_entries: list = field(default_factory=list)
    step_ledger_gaps: list = field(default_factory=list)
    sub_agent_counter: dict = field(default_factory=lambda: {'count': 0})
    python_call_cache: dict[str, Any] = field(default_factory=dict)
    download_call_cache: dict[str, Any] = field(default_factory=dict)
    last_checkpointed_count: int = 0
    last_nudge_rounds: dict[str, int] = field(default_factory=dict)
    pinned_skills: list[str] = field(default_factory=list)
    cheap_calls_used: int = 0
    expensive_calls_used: int = 0
    sufficiency_bounces: int = 0
    python_opened_paths: set[str] = field(default_factory=set)
    chunk_registry: dict[str, dict] = field(default_factory=dict)
    async_poll_counts: dict[str, int] = field(default_factory=dict)
    async_create_rounds: dict[str, int] = field(default_factory=dict)
    tool_error_streak: dict[str, list[str]] = field(default_factory=dict)
    disabled_tools: set[str] = field(default_factory=set)
    disabled_this_round: set[str] = field(default_factory=set)
    consecutive_unproductive: int = 0
    progress_tracker: ProgressTracker = field(default_factory=ProgressTracker)
    replan_fire_counts: dict[str, int] = field(default_factory=dict)
    budget_exceeded: bool = False
    replan_requested: bool = False
