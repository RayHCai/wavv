from __future__ import annotations

import logging
import re as _re
import threading
import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, PrivateAttr

from shared.constants import TaskStatus

# Core task envelope (orchestrator → agent-runtime)


class TaskRequest(BaseModel):
    """Payload the orchestrator enqueues for the agent-runtime."""

    task_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    agent_task_id: str = Field(..., description='External task ID from the caller')
    auth_token: str = Field(..., description='Scoped auth token for this task')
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


# Default model routing map — keyed by phase.

DEFAULT_MODEL_ROUTING: dict[str, str] = {
    'plan': 'claude-opus-4-6',
    'execute': 'claude-sonnet-4-6',
    'analyze': 'claude-sonnet-4-6',
    'draft': 'claude-sonnet-4-6',
    'evaluate': 'claude-sonnet-4-6',
    'replan': 'claude-opus-4-6',
}


# ---------------------------------------------------------------------------
# Skill runtime configuration models
# ---------------------------------------------------------------------------
# These types represent per-skill configuration overrides.  All fields are
# Optional so the merge chain can distinguish "not set" from "set to a
# value".  See agent_runtime/skill_config.py for the merge logic.


class ExecutionLimits(BaseModel):
    """Execution limit overrides declared by a skill."""

    max_tool_rounds: int | None = None
    timeout_seconds: int | None = None
    max_mcp_calls: int | None = None
    context_budget_chars: int | None = None
    checkpoint_interval: int | None = None
    tool_result_limit: int | None = None
    reasoning_summary_limit: int | None = None
    max_tokens: int | None = None
    error_circuit_breaker_threshold: int | None = None
    max_unproductive_rounds: int | None = None


class EvaluationConfig(BaseModel):
    """Per-skill evaluation overrides."""

    passing_score: int | None = None
    exclude_base_rules: list[str] = Field(
        default_factory=list,
        description='General rule IDs to disable (e.g. ["G1"] to skip citation check)',
    )
    additional_rules: list[dict[str, Any]] = Field(
        default_factory=list,
        description='Extra skill-specific evaluation rules',
    )
    max_eval_retries: int | None = None


class PlannerConfig(BaseModel):
    """Per-skill planner token budgets."""

    plan_max_tokens: int | None = None
    replan_max_tokens: int | None = None
    prior_output_truncation: int | None = None


class NudgeConfig(BaseModel):
    """Per-skill nudge heuristics.

    idle_rounds: fire a nudge when the agent goes N rounds without
    adding evidence or producing output.
    cooldown: minimum rounds between nudge injections.
    """

    idle_rounds: int | None = None
    cooldown: int | None = None


class OutputSchemaConfig(BaseModel):
    """Per-skill output schema overrides."""

    exclude_base: list[str] = Field(
        default_factory=list,
        description='Base fields to exclude from output schema (e.g. ["confidence_score"])',
    )


class ToolDeclaration(BaseModel):
    """Tool metadata declared by a skill."""

    name: str
    primary_input: str | None = None
    capabilities: list[str] = Field(default_factory=list)


class SkillFrontmatter(BaseModel):
    """Unified skill runtime configuration.

    All fields are optional — missing fields inherit from defaults via the
    merge chain (global defaults → task overrides → runtime caps).
    """

    execution: ExecutionLimits = Field(default_factory=ExecutionLimits)
    models: dict[str, str] = Field(
        default_factory=dict,
        description='Per-phase model overrides (plan, execute, evaluate, classify, etc.)',
    )
    evaluation: EvaluationConfig = Field(default_factory=EvaluationConfig)
    planner: PlannerConfig = Field(default_factory=PlannerConfig)
    nudge: NudgeConfig = Field(default_factory=NudgeConfig)
    output_schema: OutputSchemaConfig = Field(default_factory=OutputSchemaConfig)
    tools: list[ToolDeclaration] = Field(default_factory=list)
    required_tools: list[str] = Field(default_factory=list)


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
    model_routing: dict[str, str] = Field(
        default_factory=lambda: dict(DEFAULT_MODEL_ROUTING),
        description='Model selection map keyed by phase (plan/execute/analyze/draft/evaluate/replan)',
    )
    execution_budget: ExecutionBudget = Field(default_factory=ExecutionBudget)
    max_llm_calls: int = Field(
        default=100,
        description='LLM call budget for this skill',
    )
    frontmatter: SkillFrontmatter = Field(
        default_factory=SkillFrontmatter,
        description='Merged runtime configuration (global defaults + task overrides)',
    )

    def resolve_model(self, phase: str) -> str:
        """Return the model ID for a given phase."""
        return self.model_routing.get(phase, self.model)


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
    plan_text: str = Field(default='', description='Free-form execution strategy')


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
            'E.g. "results.total_value", "summary.key_finding", "methodology.data_sources[0]"'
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

_EIN_PATTERN = _re.compile(r'^\d{2}-?\d{7}$')
_MAX_DOLLAR_AMOUNT = 1_000_000_000_000  # $1 trillion sanity cap
_DOLLAR_KEYWORDS = frozenset(
    ('amount', 'total', 'tax', 'penalty', 'liability', 'payment', 'balance')
)
_ledger_logger = logging.getLogger(__name__ + '.ledger')


def _validate_entry(entry: EvidenceEntry) -> list[str]:
    """Lightweight sanity checks on ledger entries. Returns warnings (not errors)."""
    warnings: list[str] = []
    fp = entry.field_path.lower()
    val = entry.value

    # EIN format check
    if 'ein' in fp and isinstance(val, str):
        cleaned = val.replace('-', '').replace(' ', '')
        if cleaned.isdigit() and not _EIN_PATTERN.match(val.replace(' ', '')):
            warnings.append(f'EIN format suspect: {val!r} (expected XX-XXXXXXX)')

    # Dollar amount sanity
    if (
        any(kw in fp for kw in _DOLLAR_KEYWORDS)
        and isinstance(val, (int, float))
        and abs(val) > _MAX_DOLLAR_AMOUNT
    ):
        warnings.append(f'Dollar amount out of range: {val} for {entry.field_path}')

    return warnings


class EvidenceLedger(BaseModel):
    """Structured evidence accumulator carried across steps and attempts."""

    entries: list[EvidenceEntry] = Field(default_factory=list)
    gaps: list[UnresolvedGap] = Field(default_factory=list)
    document_refs: list[str] = Field(
        default_factory=list,
        description='Document IDs / file paths referenced during execution',
    )

    def add_entry(self, entry: EvidenceEntry) -> None:
        warnings = _validate_entry(entry)
        for w in warnings:
            _ledger_logger.warning('Ledger entry validation: %s', w)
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


# Scratch pad — free-form markdown workspace for agent reasoning


class ScratchPadVersion(BaseModel):
    """A single versioned snapshot of the scratch pad content."""

    version: int = Field(description='Auto-incrementing version number')
    content: str = Field(description='Full scratch pad content at this version')
    step_number: int = Field(description='Step that produced this version')
    timestamp: datetime = Field(default_factory=datetime.utcnow)


class ScratchPad(BaseModel):
    """Persistent markdown scratch pad for agent reasoning and working notes.

    Thread-safe: ``write()`` and ``append()`` use an internal lock so parallel
    steps can safely share a single scratch pad instance.
    """

    content: str = Field(default='', description='Current scratch pad markdown content')
    versions: list[ScratchPadVersion] = Field(
        default_factory=list,
        description='Full version history — every write/append creates a snapshot',
    )
    _version_counter: int = PrivateAttr(default=0)
    _lock: threading.Lock = PrivateAttr(default_factory=threading.Lock)

    def write(self, content: str, step_number: int) -> int:
        """Replace entire scratch pad content. Returns version number."""
        with self._lock:
            self._version_counter += 1
            self.content = content
            self.versions.append(
                ScratchPadVersion(
                    version=self._version_counter,
                    content=content,
                    step_number=step_number,
                )
            )
            return self._version_counter

    def append(self, text: str, step_number: int) -> int:
        """Append text to the scratch pad. Returns version number."""
        with self._lock:
            self._version_counter += 1
            self.content = self.content + '\n' + text if self.content else text
            self.versions.append(
                ScratchPadVersion(
                    version=self._version_counter,
                    content=self.content,
                    step_number=step_number,
                )
            )
            return self._version_counter

    def read(self) -> str:
        """Return current scratch pad content."""
        return self.content


# Evaluation metrics — generated pre-planning to define success criteria


class EvaluationRule(BaseModel):
    """A single evaluation rule or success criterion."""

    rule_id: str = Field(
        description='Short unique identifier for this rule (e.g. "R1")'
    )
    category: str = Field(
        description=(
            'Category: "task_specific" for rules derived from the task prompt, '
            '"plan_derived" for rules derived from the execution plan, '
            'or "general" for universal quality mandates'
        )
    )
    description: str = Field(
        description='Human-readable description of what this rule checks'
    )
    check_instruction: str = Field(
        description='Precise instruction for the evaluator LLM on how to verify this rule'
    )
    severity: str = Field(
        default='required',
        description=(
            '"required" (must pass unless agent provides reasoning) or '
            '"advisory" (should pass but lower weight)'
        ),
    )


class EvaluationMetrics(BaseModel):
    """Pre-computed success criteria generated before planning begins.

    Contains task-specific expectations and general quality mandates.
    The evaluator uses these as the scoring rubric for the final output.
    """

    task_summary: str = Field(
        description='One-sentence summary of what a correct output looks like'
    )
    rules: list[EvaluationRule] = Field(
        default_factory=list,
        description='Ordered list of evaluation rules (task-specific + general)',
    )
    expected_output_schema: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            'Dynamically generated JSON Schema describing the expected output '
            'structure for this task. Produced by the metrics generator LLM '
            'based on the task description and context.'
        ),
    )

    def to_prompt(self) -> str:
        """Render the metrics as a prompt block for the evaluator."""
        lines = [f'## Evaluation Rubric\n\nExpected output: {self.task_summary}\n']
        if self.expected_output_schema:
            import json

            lines.append('### Expected Output Schema\n')
            lines.append(
                f'```json\n{json.dumps(self.expected_output_schema, indent=2)}\n```\n'
            )
        lines.append('### Rules\n')
        for r in self.rules:
            tag = 'REQUIRED' if r.severity == 'required' else 'ADVISORY'
            lines.append(
                f'- **[{r.rule_id}]** ({tag} — {r.category}): {r.description}\n'
                f'  Check: {r.check_instruction}'
            )
        return '\n'.join(lines)


class RuleResult(BaseModel):
    """Evaluation result for a single rule."""

    rule_id: str = Field(description='The rule ID being evaluated')
    passed: bool = Field(description='Whether the output satisfies this rule')
    reasoning: str = Field(description='Why this rule passed or failed')
    agent_bypass_accepted: bool = Field(
        default=False,
        description=(
            'True if the rule technically failed but the agent provided '
            'acceptable reasoning for bypassing it'
        ),
    )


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
    rule_results: list[RuleResult] = Field(
        default_factory=list,
        description='Per-rule evaluation results from the metrics-based evaluation',
    )
    skill_gaps: list[dict] = Field(
        default_factory=list,
        description=(
            'Missing capabilities or tools that limited output quality. '
            'Each entry has: gap_description, impact (high/medium/low), '
            'affected_rules (list of rule IDs), suggested_capability.'
        ),
    )
    reason_code: str | None = Field(
        default=None,
        description=(
            'Machine-readable reason code for infrastructure failures '
            '(e.g. no_output_captured). When set, re-planning is unlikely to help.'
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
