from __future__ import annotations

import threading
import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, PrivateAttr

from shared.constants import Complexity, TaskStatus

# Core task envelope (orchestrator → agent-runtime)


class TaskRequest(BaseModel):
    """Payload the orchestrator enqueues for the agent-runtime."""

    task_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    agent_task_id: str = Field(..., description='External task ID from the caller')
    auth_token: str = Field(..., description='Scoped auth token for this task')
    complexity: str = Field(
        default=Complexity.LOW,
        description='Classified complexity level (low/medium/high)',
    )
    complexity_signals: list[str] = Field(
        default_factory=list,
        description='Lexical signals that informed the complexity rating',
    )
    allowed_tools: list[str] = Field(
        default_factory=list,
        description='Subset of ToolName.* the agent is allowed to use',
    )
    input_context: dict[str, Any] = Field(
        default_factory=dict,
        description='Arbitrary structured context forwarded to the agent',
    )
    created_at: datetime = Field(default_factory=datetime.utcnow)
    instructions_override: str | None = Field(
        default=None,
        description='If set, overrides the skill instructions (used by sub-agent spawning)',
    )


# Execution budget (must be defined before SkillConfig)


class ExecutionBudget(BaseModel):
    """Guards against runaway re-planning spirals."""

    max_steps: int = Field(default=25, description='Hard cap on total executed steps')
    max_replanning_cycles: int = Field(
        default=3, description='Max mid-execution re-plans before forcing continuation'
    )
    max_sub_agents: int = Field(default=3, description='Max sub-agent spawns per task')
    step_timeout_seconds: int = Field(
        default=120,
        description='Wall-clock timeout per step in seconds (0 = no limit)',
    )


# LLM call budget — hard ceiling on total LLM calls per task


class CallBudget(BaseModel):
    """Tracks and limits total LLM calls across all phases of a task.

    Thread-safe: ``consume()`` uses an internal lock so parallel steps can
    safely share a single budget instance.
    """

    max_calls: int = Field(default=25, description='Hard cap on total LLM calls')
    used: int = Field(default=0, description='Number of LLM calls consumed so far')
    _lock: threading.Lock = PrivateAttr(default_factory=threading.Lock)

    def consume(self, n: int = 1) -> None:
        with self._lock:
            self.used += n
            if self.used > self.max_calls:
                msg = f'LLM call budget exhausted: used {self.used}/{self.max_calls}'
                raise BudgetExhaustedError(msg)

    @property
    def remaining(self) -> int:
        return max(0, self.max_calls - self.used)

    @property
    def at_warning_threshold(self) -> bool:
        return self.used >= self.max_calls * 0.8


class BudgetExhaustedError(RuntimeError):
    """Raised when the LLM call budget is exhausted."""


# Context resolution manifest


class ContextManifestEntry(BaseModel):
    """One entry in the context resolution manifest."""

    resource_id: str
    resource_type: str
    status: str = Field(description="'ok' or 'error'")
    content_length: int = 0
    error: str | None = None
    download_url: str | None = Field(
        default=None,
        description='Pre-signed download URL if the resource is a downloadable file',
    )
    downloadable: bool = Field(
        default=False,
        description='True if the resource has a download URL and can be fetched via download_file',
    )


# Default model routing map — keyed by phase and complexity.
# Re-plan always uses Opus; analysis sub-agent uses Opus at medium+.

DEFAULT_MODEL_ROUTING: dict[str, dict[str, str]] = {
    'plan': {
        Complexity.LOW: 'claude-sonnet-4-6',
        Complexity.MEDIUM: 'claude-sonnet-4-6',
        Complexity.HIGH: 'claude-opus-4-6',
    },
    'execute': {
        Complexity.LOW: 'claude-sonnet-4-6',
        Complexity.MEDIUM: 'claude-sonnet-4-6',
        Complexity.HIGH: 'claude-sonnet-4-6',
    },
    'analyze': {
        Complexity.LOW: 'claude-sonnet-4-6',
        Complexity.MEDIUM: 'claude-opus-4-6',
        Complexity.HIGH: 'claude-opus-4-6',
    },
    'draft': {
        Complexity.LOW: 'claude-sonnet-4-6',
        Complexity.MEDIUM: 'claude-sonnet-4-6',
        Complexity.HIGH: 'claude-sonnet-4-6',
    },
    'evaluate': {
        Complexity.LOW: 'claude-sonnet-4-6',
        Complexity.MEDIUM: 'claude-sonnet-4-6',
        Complexity.HIGH: 'claude-opus-4-6',
    },
    'replan': {
        Complexity.LOW: 'claude-opus-4-6',
        Complexity.MEDIUM: 'claude-opus-4-6',
        Complexity.HIGH: 'claude-opus-4-6',
    },
}


# Skill configuration (loaded by agent-runtime)


class SkillConfig(BaseModel):
    """Defines what an agent can do."""

    allowed_tools: list[str]
    instructions: str = Field(
        default='',
        description='Task-specific system prompt injected into the planner and executor',
    )
    output_schema: dict[str, Any] = Field(
        default_factory=dict,
        description='JSON Schema that the agent output must satisfy',
    )
    max_steps: int = 10
    model: str = 'claude-sonnet-4-6'
    model_routing: dict[str, dict[str, str]] = Field(
        default_factory=lambda: dict(DEFAULT_MODEL_ROUTING),
        description='Model selection map keyed by phase (plan/execute/analyze/draft/evaluate/replan) and complexity (low/medium/high)',
    )
    execution_budget: ExecutionBudget = Field(default_factory=ExecutionBudget)
    max_llm_calls: int = Field(
        default=25,
        description='Base LLM call budget for this skill (scaled by complexity multiplier)',
    )
    min_complexity: str | None = Field(
        default=None,
        description='Minimum complexity floor for this skill. If set, the task complexity '
        'will be raised to at least this level.',
    )

    def resolve_model(self, phase: str, complexity: str) -> str:
        """Return the model ID for a given phase and complexity level."""
        phase_map = self.model_routing.get(phase, {})
        return phase_map.get(complexity, self.model)


# Plan produced by the planning step


class PlanStep(BaseModel):
    step_number: int
    description: str
    tool: str | None = None
    inputs: dict[str, Any] = Field(default_factory=dict)
    depends_on: list[int] = Field(
        default_factory=list,
        description=(
            'Step numbers this step depends on. A step will not execute '
            'until all its dependencies have completed. Empty = no dependencies.'
        ),
    )
    mcp_required: bool = Field(
        default=True,
        description=(
            'Whether this step requires MCP connectivity. If False, '
            'MCP failures will be annotated as skipped rather than failing the step.'
        ),
    )
    timeout_seconds: int | None = Field(
        default=None,
        description='Per-step timeout override in seconds. If None, a heuristic default is used.',
    )
    max_llm_calls: int | None = Field(
        default=None,
        description='Maximum LLM calls allowed for this step. If None, no per-step limit.',
    )
    expected_output: dict[str, Any] | None = Field(
        default=None,
        description=(
            'Expected output contract for this step. Keys: '
            '"type" (e.g. "numeric_data", "document_text", "structured_json", '
            '"file_path", "search_results", "draft_text"), '
            '"required_fields" (list of field names that must be present), '
            '"min_numeric_values" (minimum count of numeric values expected). '
            'Used by reassess to validate step output programmatically.'
        ),
    )


class AgentPlan(BaseModel):
    task_id: str
    steps: list[PlanStep]


# Step execution result


class StepAssessment(BaseModel):
    """Result of the re-reasoning step after each plan step execution."""

    assessment: str = Field(description="'sufficient', 'insufficient', or 'unexpected'")
    reasoning: str = Field(description='Why the agent reached this assessment')
    revised_steps: list[PlanStep] | None = Field(
        default=None,
        description='Replacement steps for the remainder of the plan, or null if no change',
    )
    next_step: str = Field(
        default='', description='Description of the immediate next action'
    )


class PlanRevision(BaseModel):
    """Advisory plan revision suggested by tool-level reasoning."""

    added_steps: list[str] = Field(default_factory=list)
    removed_steps: list[str] = Field(default_factory=list)


class ToolReasoningStep(BaseModel):
    """Structured reasoning inserted after each tool call result."""

    step: int = Field(description='Current step number')
    type: str = Field(default='reasoning')
    assessment: str = Field(description="'sufficient', 'insufficient', or 'unexpected'")
    reasoning: str = Field(
        description='What was learned and why the plan does or does not need revision'
    )
    plan_revision: PlanRevision | None = Field(
        default=None,
        description='Suggested plan changes if assessment is insufficient or unexpected',
    )


class StepResult(BaseModel):
    step_number: int
    success: bool
    output: Any = None
    error: str | None = None
    skipped_mcp: bool = Field(
        default=False,
        description='True if an MCP call failed but the step continued (non-required MCP)',
    )
    assessment: StepAssessment | None = None
    reasoning_steps: list[ToolReasoningStep] = Field(default_factory=list)
    ledger_entries: list[EvidenceEntry] = Field(
        default_factory=list,
        description='Evidence entries extracted during this step',
    )
    ledger_gaps: list[UnresolvedGap] = Field(
        default_factory=list,
        description='Unresolved gaps identified during this step',
    )


# Evidence ledger — structured accumulator for cross-step and cross-attempt state


class EvidenceEntry(BaseModel):
    """A single piece of evidence extracted during step execution."""

    field_path: str = Field(
        description=(
            'Dot-delimited path into the output schema this evidence populates. '
            'E.g. "analysis.challenged_amount", "calculation_trail.component_values[0].value"'
        )
    )
    value: Any = Field(description='The extracted value (string, number, list, dict)')
    source: str = Field(
        description=(
            'Attribution: document ID, cell reference, MCP tool name, '
            'or "context:<resource_id>" for pre-fetched context'
        )
    )
    step_number: int = Field(description='Step that produced this entry')
    confidence: str = Field(
        default='high',
        description="'high', 'medium', or 'low' — how confident the extraction is",
    )
    note: str = Field(
        default='', description='Optional free-text note about this entry'
    )


class UnresolvedGap(BaseModel):
    """Records a specific piece of information the agent searched for but could not find."""

    field_path: str = Field(description='Output schema field this gap relates to')
    description: str = Field(description='What was searched for')
    queries_tried: list[str] = Field(
        default_factory=list, description='Search queries attempted'
    )
    step_number: int = Field(description='Step that recorded the gap')


class LedgerConflict(BaseModel):
    """Records a merge conflict when two ledger entries share the same field_path."""

    field_path: str
    kept_value: Any
    discarded_value: Any
    kept_source: str
    discarded_source: str


_CONFIDENCE_RANK: dict[str, int] = {'high': 3, 'medium': 2, 'low': 1}


class EvidenceLedger(BaseModel):
    """Structured evidence accumulator carried across steps and attempts."""

    entries: list[EvidenceEntry] = Field(default_factory=list)
    gaps: list[UnresolvedGap] = Field(default_factory=list)
    document_refs: list[str] = Field(
        default_factory=list,
        description='Document IDs / file paths referenced during execution',
    )

    def add_entry(self, entry: EvidenceEntry) -> None:
        self.entries.append(entry)

    def add_gap(self, gap: UnresolvedGap) -> None:
        self.gaps.append(gap)

    def add_document_ref(self, ref: str) -> None:
        if ref not in self.document_refs:
            self.document_refs.append(ref)

    def get_entries_for_field(self, field_path: str) -> list[EvidenceEntry]:
        return [e for e in self.entries if e.field_path == field_path]

    def get_gaps_for_field(self, field_path: str) -> list[UnresolvedGap]:
        return [g for g in self.gaps if g.field_path == field_path]

    def has_entry(self, field_path: str) -> bool:
        """Return True if any non-internal entry exists for this field."""
        return any(
            e.field_path == field_path
            for e in self.entries
            if not e.field_path.startswith('_')
        )

    def best_value(self, field_path: str) -> Any | None:
        """Return the highest-confidence value for a field, or None."""
        best: EvidenceEntry | None = None
        for e in self.entries:
            if e.field_path != field_path or e.field_path.startswith('_'):
                continue
            if (
                best is None
                or _CONFIDENCE_RANK.get(e.confidence, 0)
                > _CONFIDENCE_RANK.get(best.confidence, 0)
                or (
                    _CONFIDENCE_RANK.get(e.confidence, 0)
                    == _CONFIDENCE_RANK.get(best.confidence, 0)
                    and e.step_number > best.step_number
                )
            ):
                best = e
        return best.value if best is not None else None

    def populated_fields(self) -> set[str]:
        return {e.field_path for e in self.entries if not e.field_path.startswith('_')}

    def gap_fields(self) -> set[str]:
        return {g.field_path for g in self.gaps}

    def to_field_map(self) -> dict[str, Any]:
        """Return dict mapping field_path to the best (highest confidence) entry value."""
        best: dict[str, EvidenceEntry] = {}
        for e in self.entries:
            if e.field_path.startswith('_'):
                continue
            existing = best.get(e.field_path)
            if existing is None or _CONFIDENCE_RANK.get(
                e.confidence, 0
            ) > _CONFIDENCE_RANK.get(existing.confidence, 0):
                best[e.field_path] = e
        return {k: v.value for k, v in best.items()}

    def partition(self, field_prefixes: list[str]) -> EvidenceLedger:
        """Return a new ledger containing only entries matching any of the given prefixes.

        Also includes entries from the ``_document_refs`` internal field and
        gaps whose field_path matches any prefix.
        """
        filtered_entries = [
            e
            for e in self.entries
            if e.field_path.startswith('_')
            or any(e.field_path.startswith(p) for p in field_prefixes)
        ]
        filtered_gaps = [
            g
            for g in self.gaps
            if any(g.field_path.startswith(p) for p in field_prefixes)
        ]
        return EvidenceLedger(
            entries=list(filtered_entries),
            gaps=list(filtered_gaps),
            document_refs=list(self.document_refs),
        )

    def merge(
        self,
        other: EvidenceLedger,
    ) -> list[LedgerConflict]:
        """Merge *other* ledger into self using last-write-wins by confidence.

        For entries sharing the same ``field_path``, keeps the one with higher
        confidence; ties broken by higher step_number.  Returns a list of
        conflicts where values were discarded.

        Gaps are unioned (deduplicated by field_path).  Document refs are unioned.
        """
        conflicts: list[LedgerConflict] = []

        # Build a map of our best entries by field_path
        self_best: dict[str, EvidenceEntry] = {}
        for e in self.entries:
            if e.field_path.startswith('_'):
                continue
            existing = self_best.get(e.field_path)
            if existing is None or _CONFIDENCE_RANK.get(
                e.confidence, 0
            ) > _CONFIDENCE_RANK.get(existing.confidence, 0):
                self_best[e.field_path] = e

        for e in other.entries:
            if e.field_path.startswith('_'):
                # Internal entries always merge without conflict
                self.add_entry(e)
                continue

            existing = self_best.get(e.field_path)
            if existing is None:
                # No conflict — add directly
                self.add_entry(e)
                self_best[e.field_path] = e
            else:
                e_rank = _CONFIDENCE_RANK.get(e.confidence, 0)
                ex_rank = _CONFIDENCE_RANK.get(existing.confidence, 0)
                if e_rank > ex_rank or (
                    e_rank == ex_rank and e.step_number > existing.step_number
                ):
                    # Incoming wins
                    conflicts.append(
                        LedgerConflict(
                            field_path=e.field_path,
                            kept_value=e.value,
                            discarded_value=existing.value,
                            kept_source=e.source,
                            discarded_source=existing.source,
                        )
                    )
                    self.add_entry(e)
                    self_best[e.field_path] = e
                elif e.value != existing.value:
                    # Existing wins but record the conflict
                    conflicts.append(
                        LedgerConflict(
                            field_path=e.field_path,
                            kept_value=existing.value,
                            discarded_value=e.value,
                            kept_source=existing.source,
                            discarded_source=e.source,
                        )
                    )

        # Merge gaps (deduplicate by field_path)
        existing_gap_fields = {g.field_path for g in self.gaps}
        for g in other.gaps:
            if g.field_path not in existing_gap_fields:
                self.add_gap(g)
                existing_gap_fields.add(g.field_path)

        # Merge document refs
        for ref in other.document_refs:
            self.add_document_ref(ref)

        return conflicts

    def to_summary(self) -> str:
        """Render a text summary suitable for injection into LLM prompts."""
        parts: list[str] = ['## Evidence Ledger\n']
        if self.entries:
            parts.append('### Findings\n')
            for e in self.entries:
                if e.field_path.startswith('_'):
                    continue
                parts.append(
                    f'- **{e.field_path}** = {e.value!r} '
                    f'(source: {e.source}, step {e.step_number}, '
                    f'confidence: {e.confidence})'
                )
        if self.gaps:
            parts.append('\n### Unresolved Gaps\n')
            for g in self.gaps:
                queries = ', '.join(f'"{q}"' for q in g.queries_tried) or 'none'
                parts.append(
                    f'- **{g.field_path}**: {g.description} '
                    f'(queries tried: {queries}, step {g.step_number})'
                )
        if self.document_refs:
            parts.append('\n### Referenced Documents\n')
            for ref in self.document_refs:
                parts.append(f'- {ref}')
        return '\n'.join(parts)

    def to_compact_summary(self) -> str:
        """Render a compact summary for re-plan prompts, including values and source."""
        lines: list[str] = []
        if self.entries:
            lines.append('EXTRACTED VALUES:')
            for e in self.entries:
                if e.field_path.startswith('_'):
                    continue
                src_short = (e.source or 'unknown')[:50]
                lines.append(
                    f'  {e.field_path}={e.value!r} [conf:{e.confidence}, src:{src_short}]'
                )
        if self.gaps:
            lines.append('GAPS TO FILL:')
            for g in self.gaps:
                queries = '; '.join(f'"{q}"' for q in g.queries_tried[:3]) or 'none'
                lines.append(
                    f'  {g.field_path}=MISSING — {g.description} (tried: {queries})'
                )
        return '\n'.join(lines) if lines else '(no evidence recorded)'


# Self-evaluation result (produced by the evaluator after execution)


class SelfEvaluation(BaseModel):
    passed: bool = Field(description='Whether the output meets the task requirements')
    score: int = Field(description='Quality score from 1 to 10')
    feedback: str = Field(description='Detailed feedback on the output quality')
    issues: list[str] = Field(
        default_factory=list,
        description='Specific issues that should be addressed in a re-plan',
    )
    step_feedback: list[str] = Field(
        default_factory=list,
        description='Per-step execution details for re-planning context',
    )
    recommended_complexity: str | None = Field(
        default=None,
        description=(
            'If set, the evaluator recommends upgrading task complexity '
            'to this level for re-planning (e.g. "medium" or "high")'
        ),
    )


# Final task result (agent-runtime → orchestrator)


class TaskResult(BaseModel):
    task_id: str
    status: str = TaskStatus.COMPLETED
    output: Any = None
    error: str | None = None
    plan: AgentPlan | None = None
    step_results: list[StepResult] = Field(default_factory=list)
    budget_exceeded: bool = Field(
        default=False,
        description='True when execution stopped early due to budget limits',
    )
    completed_at: datetime = Field(default_factory=datetime.utcnow)


# Task status response (for polling endpoint)


class TaskStatusResponse(BaseModel):
    task_id: str
    status: str
    result: TaskResult | None = None
    created_at: datetime | None = None


# RBAC primitives


class OrgPermissions(BaseModel):
    org_id: str
    allowed_tools: list[str] = Field(default_factory=list)
