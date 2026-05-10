from __future__ import annotations

import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, PrivateAttr

from app.core.constants import ModelName, TaskStatus

# ---------------------------------------------------------------------------
# Task classification (produced by the pre-execution Haiku classifier)
# ---------------------------------------------------------------------------

TaskType = Literal['research', 'retrieval', 'automation', 'combined', 'undefined']
TaskComplexity = Literal['easy', 'medium', 'hard', 'complex']


# ---------------------------------------------------------------------------
# Final agent output (Pydantic-enforced, never LLM-defined)
# ---------------------------------------------------------------------------


class UncertaintyItem(BaseModel):
    """A specific uncertain element in the agent's output."""

    location: str = Field(
        description=(
            'Where in output_text the uncertainty appears '
            '(e.g., "paragraph 2", "Line 5 amount")'
        )
    )
    reason: Literal[
        'data_not_found',
        'conflicting_sources',
        'unverified_calculation',
        'statutory_question_unresolved',
        'low_confidence',
    ]
    description: str = Field(description='What specifically is uncertain and why')
    attempted_sources: list[str] = Field(
        default_factory=list,
        description='Sources checked before flagging uncertainty',
    )


class AgentOutput(BaseModel):
    """The fixed shape every agent run must produce.

    Hard output contract: {"output_text": str, "output_docs": str[], "citations": str[]}.

    ``citations`` is an ordered list of source IDs or URLs.  The item at
    index ``i`` is the source for the inline marker ``[i+1]`` that appears in
    ``output_text``.  Every chunk ID or website URL cited in the text MUST
    have a corresponding entry here.  Example::

        {
            "output_text": "The rate is 21% [1] as confirmed by the IRS [2].",
            "citations": ["chunk_abc123", "https://www.irs.gov/..."],
            "output_docs": ["chunk_abc123"]
        }
    """

    output_text: str = Field(
        description='Free-form natural-language answer for the caller'
    )
    output_docs: list[str] = Field(
        default_factory=list,
        description='Document IDs / URIs produced or referenced by the run',
    )
    citations: list[str] = Field(
        default_factory=list,
        description=(
            'Ordered citation sources. citations[i] is the chunk ID or URL '
            'for the inline marker [i+1] in output_text. Every source cited '
            'in output_text must have an entry here.'
        ),
    )
    uncertainty_items: list[UncertaintyItem] = Field(
        default_factory=list,
        description=(
            'Structured list of uncertain elements. Each item corresponds '
            'to a [DRAFT — REQUIRES REVIEW] marker in output_text. Empty '
            'list means the output has no flagged uncertainties.'
        ),
    )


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
    streaming: bool = Field(
        default=True,
        description=(
            'When True, the agent runtime pushes incremental progress events '
            '(thinking / tool_use / content_delta) to the core API stream-events '
            'endpoint as the run progresses. The final response is always '
            'submitted to the core API regardless of this flag.'
        ),
    )
    mcp_tools: list[dict[str, Any]] = Field(
        default_factory=list,
        description=(
            'Pre-discovered MCP tool schemas (name, description, inputSchema). '
            'Populated by the orchestrator to avoid redundant discovery calls '
            'in each agent-runtime process.'
        ),
    )

    @property
    def task_description(self) -> str:
        """Return the task description from input_context, defaulting to ''."""
        return self.input_context.get('task_description', '')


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


# Default model routing map — keyed by phase.

DEFAULT_MODEL_ROUTING: dict[str, str] = {
    'plan': ModelName.SONNET,
    'execute': ModelName.SONNET,
    'analyze': ModelName.SONNET,
    'draft': ModelName.SONNET,
    'evaluate': ModelName.SONNET,
    'replan': ModelName.SONNET,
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
    model: str = ModelName.SONNET
    model_routing: dict[str, str] = Field(
        default_factory=lambda: dict(DEFAULT_MODEL_ROUTING),
        description='Model selection map keyed by phase (plan/execute/analyze/draft/evaluate/replan)',
    )
    execution_budget: ExecutionBudget = Field(default_factory=ExecutionBudget)

    def resolve_model(self, phase: str) -> str:
        """Return the model ID for a given phase."""
        return self.model_routing.get(phase, self.model)


class StepResult(BaseModel):
    step_number: int
    success: bool
    output: Any = None
    error: str | None = None
    skipped_mcp: bool = Field(
        default=False,
        description='True if an MCP call failed but the step continued (non-required MCP)',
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


# Graceful degradation — structured partial results


class GapEntry(BaseModel):
    """A specific gap in the agent's output."""

    field_path: str = Field(description='Output field this gap relates to')
    description: str = Field(description='What is missing or uncertain')
    reason: Literal[
        'data_not_found', 'tool_unavailable', 'ambiguous_input', 'low_confidence'
    ]
    attempted_sources: list[str] = Field(default_factory=list)


class PartialResult(BaseModel):
    """Structured partial output with explicit gaps and confidence."""

    output: dict[str, Any] = Field(
        default_factory=dict,
        description='Best-effort output with available information',
    )
    gaps: list[GapEntry] = Field(
        default_factory=list,
        description='Explicit gaps in the output',
    )
    overall_confidence: Literal['high', 'medium', 'low', 'very_low'] = 'low'
    completeness_ratio: float = Field(
        default=0.0,
        description='Estimated fraction of task completed (0.0 to 1.0)',
    )
    usable: bool = Field(
        default=False,
        description='True if the partial output has actionable content',
    )


# ---------------------------------------------------------------------------
# New architecture models (v2 — planner-driven lifecycle)
# ---------------------------------------------------------------------------


class ExecutionBudgetAllocation(BaseModel):
    """Token-weighted budget produced by the planner.

    Distinguishes cheap tool calls (MCP lookups, file reads) from
    expensive synthesis calls (LLM reasoning).
    """

    max_tool_rounds: int
    max_mcp_calls: int
    max_llm_calls: int
    timeout_seconds: int
    context_budget_chars: int = 50_000
    tool_result_limit: int = 12_000
    execute_max_tokens: int = 16_384
    cheap_call_budget: int = Field(
        description='Budget for lightweight tool calls (MCP reads, file access)'
    )
    expensive_call_budget: int = Field(
        description='Budget for expensive synthesis/reasoning LLM calls'
    )
    min_retrieve_calls: int = Field(
        default=0,
        description='Minimum retrieval calls before output is accepted (set by planner)',
    )


class HardMetric(BaseModel):
    """A programmatic check that requires no LLM call."""

    metric_id: str
    metric_type: Literal[
        'math_check',
        'form_completeness',
        'cross_reference',
        'citation_integrity',
        'restatement_ratio',
        'filler_density',
        'enclosure_consistency',
        'information_needs_check',
    ]
    description: str
    check_params: dict[str, Any] = Field(default_factory=dict)


class SoftMetric(BaseModel):
    """An LLM-evaluated quality criterion."""

    metric_id: str
    description: str
    check_instruction: str
    severity: Literal['required', 'advisory'] = 'required'
    breakable_with_reasoning: bool = Field(
        default=True,
        description='Can be bypassed if agent provides sufficient reasoning',
    )


class PlanEvalCriteria(BaseModel):
    """Evaluation criteria produced by the planner, applied by the evaluator."""

    task_summary: str
    hard_metrics: list[HardMetric] = Field(default_factory=list)
    soft_metrics: list[SoftMetric] = Field(default_factory=list)


class ReplanTrigger(BaseModel):
    """A condition that should cause the executor to break back to planning."""

    trigger_id: str
    condition: str = Field(
        description='Natural language description of when to trigger replan'
    )
    max_fires: int = Field(
        default=1,
        description='How many times this trigger can fire before being ignored',
    )


class PlanAmendment(BaseModel):
    """Record of an incremental plan revision during execution."""

    round_num: int
    original_phase: str = ''
    amended_phase: str = ''
    reason: str = ''


class CheckpointResult(BaseModel):
    """Result of a mid-execution quality checkpoint."""

    round_num: int
    on_track: bool
    confidence: Literal['high', 'medium', 'low'] = 'medium'
    concerns: list[str] = Field(default_factory=list)
    suggestion: str = ''


class PlanOutput(BaseModel):
    """Full structured output of the planning step.

    Subsumes classification, complexity assessment, budget, skill loading
    order, evaluation criteria, and replanning triggers.
    """

    task_id: str
    task_type: TaskType
    complexity: TaskComplexity
    classification_reasoning: str = ''
    plan_text: str
    skill_load_order: list[str] = Field(
        default_factory=list,
        description='Skill names to load in order, e.g. ["excel/excel", "tax/document_retrieval"]',
    )
    budget: ExecutionBudgetAllocation
    eval_criteria: PlanEvalCriteria
    replan_triggers: list[ReplanTrigger] = Field(default_factory=list)
    progress_definition: str = Field(
        default='',
        description='Task-type-dependent progress signal for nudge detection',
    )
    checkpoint_interval: int = Field(
        default=0,
        description='Rounds between mid-execution quality checkpoints. 0 = disabled.',
    )
    amendments: list[PlanAmendment] = Field(
        default_factory=list,
        description='Incremental plan amendments recorded during execution',
    )
    initial_information_needs: list[str] = Field(
        default_factory=list,
        description=(
            'Key pieces of information the agent must find. Each entry '
            'becomes a tracked need that must be resolved or explicitly '
            'marked as searched_not_found before output submission.'
        ),
    )
    unsolvable: bool = False
    unsolvable_reason: str = ''


class FailureMode(BaseModel):
    """Evaluator's classification of why a run failed."""

    mode: Literal['bad_plan', 'bad_execution', 'insufficient_tools', 'ambiguous_input']
    reasoning: str
    specific_failures: list[str] = Field(default_factory=list)


class PriorRunContext(BaseModel):
    """Context passed to planner on re-runs (replanning or retry)."""

    scratch_pad_state: dict[str, str] = Field(default_factory=dict)
    previous_messages_summary: str = ''
    failure_reasons: list[str] = Field(default_factory=list)
    failure_mode: FailureMode | None = None
    previous_plan: PlanOutput | None = None
    previous_output: Any = None


class HardMetricResult(BaseModel):
    """Result of a single hard metric evaluation."""

    metric_id: str
    passed: bool
    detail: str


class SoftMetricResult(BaseModel):
    """Result of a single soft metric evaluation."""

    metric_id: str
    passed: bool
    reasoning: str
    bypass_accepted: bool = False


class EvaluationResult(BaseModel):
    """Result from the hybrid evaluator (replaces SelfEvaluation)."""

    passed: bool
    score: int = 0
    feedback: str = ''
    hard_metric_results: list[HardMetricResult] = Field(default_factory=list)
    soft_metric_results: list[SoftMetricResult] = Field(default_factory=list)
    failure_mode: FailureMode | None = None
    issues: list[str] = Field(default_factory=list)


# Structured scratch pad — key-value store for agent working memory


class ScratchPadSection(BaseModel):
    """A single named section of the structured scratch pad."""

    key: str
    content: str = ''
    last_updated_round: int = 0


_MIN_TRUNCATION_REMAINING = 100  # min chars to bother appending a truncated section


class StructuredScratchPad(BaseModel):
    """Key-value store with predefined sections.

    Sections: extracted_values, open_questions, current_hypothesis.
    Additional arbitrary sections can be added by the agent.
    Thread-safe via internal lock.
    """

    sections: dict[str, ScratchPadSection] = Field(default_factory=dict)
    _lock: threading.Lock = PrivateAttr(default_factory=threading.Lock)
    _progress_tracker: Any = PrivateAttr(default=None)

    def model_post_init(self, __context: Any) -> None:
        for key in ('extracted_values', 'open_questions', 'current_hypothesis'):
            if key not in self.sections:
                self.sections[key] = ScratchPadSection(key=key)

    def set_progress_tracker(self, tracker: ProgressTracker) -> None:
        """Attach a progress tracker for implicit event emission."""
        self._progress_tracker = tracker

    def write_section(self, key: str, content: str, round_num: int) -> None:
        """Replace content of a section (creates it if needed)."""
        with self._lock:
            old_section = self.sections.get(key)
            self.sections[key] = ScratchPadSection(
                key=key, content=content, last_updated_round=round_num
            )
        # Emit progress events outside the lock to avoid lock inversion
        if self._progress_tracker is not None:
            if key == 'extracted_values':
                self._progress_tracker.record_event(
                    'new_value_extracted', round_num, detail=f'write:{key}'
                )
            elif key == 'current_hypothesis':
                self._progress_tracker.record_event(
                    'hypothesis_updated', round_num, detail=f'write:{key}'
                )
            elif key == 'open_questions' and old_section is not None:
                old_lines = (
                    len(
                        [
                            ln
                            for ln in old_section.content.strip().split('\n')
                            if ln.strip()
                        ]
                    )
                    if old_section.content.strip()
                    else 0
                )
                new_lines = (
                    len([ln for ln in content.strip().split('\n') if ln.strip()])
                    if content.strip()
                    else 0
                )
                if new_lines < old_lines:
                    self._progress_tracker.record_event(
                        'open_question_resolved',
                        round_num,
                        detail=f'reduced from {old_lines} to {new_lines} questions',
                    )

    def replace_section(self, key: str, content: str, round_num: int) -> None:
        """Explicitly replace content of a section (destructive overwrite)."""
        with self._lock:
            self.sections[key] = ScratchPadSection(
                key=key, content=content, last_updated_round=round_num
            )
        if self._progress_tracker is not None:
            if key == 'extracted_values':
                self._progress_tracker.record_event(
                    'new_value_extracted', round_num, detail=f'replace:{key}'
                )
            elif key == 'current_hypothesis':
                self._progress_tracker.record_event(
                    'hypothesis_updated', round_num, detail=f'replace:{key}'
                )

    def append_section(self, key: str, content: str, round_num: int) -> None:
        """Append content to a section (creates it if needed)."""
        with self._lock:
            if key in self.sections:
                existing = self.sections[key].content
                new_content = existing + '\n' + content if existing else content
                self.sections[key] = ScratchPadSection(
                    key=key, content=new_content, last_updated_round=round_num
                )
            else:
                self.sections[key] = ScratchPadSection(
                    key=key, content=content, last_updated_round=round_num
                )
        # Emit progress events outside the lock
        if self._progress_tracker is not None:
            if key == 'extracted_values':
                self._progress_tracker.record_event(
                    'new_value_extracted', round_num, detail=f'append:{key}'
                )
            elif key == 'current_hypothesis':
                self._progress_tracker.record_event(
                    'hypothesis_updated', round_num, detail=f'append:{key}'
                )

    def read_section(self, key: str) -> str:
        """Return content of a section (empty string if not found)."""
        sec = self.sections.get(key)
        return sec.content if sec else ''

    def read_all(self) -> dict[str, str]:
        """Return all sections as a dict."""
        return {k: v.content for k, v in self.sections.items()}

    def to_summary(self) -> str:
        """Render all sections as a text summary for prompt injection."""
        parts: list[str] = []
        for key, sec in self.sections.items():
            if sec.content:
                parts.append(f'### {key}\n{sec.content}')
        return '\n\n'.join(parts) if parts else '(scratch pad is empty)'

    def to_capped_summary(self, max_chars: int = 4000) -> str:
        """Render sections for context injection, capped to *max_chars*.

        If the full summary fits, returns it verbatim.  Otherwise includes
        as many complete sections as possible within budget and appends a
        truncation note directing the agent to ``read_section`` for full
        data.
        """
        full = self.to_summary()
        if full == '(scratch pad is empty)' or len(full) <= max_chars:
            return full

        _reserve = 150  # space for the truncation note
        parts: list[str] = []
        total = 0
        for key, sec in self.sections.items():
            if not sec.content:
                continue
            entry = f'### {key}\n{sec.content}'
            if total + len(entry) + 2 > max_chars - _reserve:
                remaining = max_chars - total - _reserve
                if remaining > _MIN_TRUNCATION_REMAINING:
                    parts.append(entry[:remaining] + '...')
                break
            parts.append(entry)
            total += len(entry) + 2

        parts.append(
            '[Scratch pad truncated for context. '
            'Call scratch_pad(action="read_section", section="<name>") '
            'for full content of any section.]'
        )
        return '\n\n'.join(parts)

    def to_compact_summary(self, max_chars: int = 3000) -> str:
        """Render a compact key-value representation for downstream consumers.

        Omits section headers and blank lines to minimize token usage in
        evaluator, critique, and recovery prompts.
        """
        parts: list[str] = []
        total = 0
        for key, sec in self.sections.items():
            if not sec.content:
                continue
            entry = f'{key}: {sec.content.strip()}'
            if total + len(entry) > max_chars:
                remaining = max_chars - total - 20
                if remaining > 0:
                    parts.append(entry[:remaining] + '...')
                break
            parts.append(entry)
            total += len(entry) + 1
        return '\n'.join(parts) if parts else '(empty)'

    def has_updates_since(self, round_num: int) -> bool:
        """Check if any section was updated after the given round."""
        return any(sec.last_updated_round > round_num for sec in self.sections.values())

    def extracted_values_count(self) -> int:
        """Count the number of extracted value entries."""
        ev = self.sections.get('extracted_values')
        if not ev or not ev.content.strip():
            return 0
        return len([ln for ln in ev.content.strip().split('\n') if ln.strip()])

    def compact_extracted_values(
        self, max_lines: int = 80, max_chars: int = 8000
    ) -> int:
        """Prune extracted_values to stay within size limits.

        When auto-captured materialization summaries inflate the section,
        this keeps the most-recent entries (which are more likely to be
        relevant to the current execution phase) and removes older
        auto-captured entries first.

        Returns the number of lines removed.
        """
        ev = self.sections.get('extracted_values')
        if not ev or not ev.content.strip():
            return 0

        lines = ev.content.strip().split('\n')
        if len(lines) <= max_lines and len(ev.content) <= max_chars:
            return 0

        # Partition into agent-written lines (no bracket prefix) and
        # auto-captured lines (prefixed with [tool_name @ round N] etc.)
        agent_lines: list[tuple[int, str]] = []
        auto_lines: list[tuple[int, str]] = []
        for i, line in enumerate(lines):
            stripped = line.strip()
            if stripped.startswith('[') and '@ round' in stripped:
                auto_lines.append((i, line))
            else:
                agent_lines.append((i, line))

        # Strategy: keep all agent-written lines, trim auto-captured
        # from the oldest first until within budget.
        kept_auto = auto_lines
        removed = 0
        while (
            len(agent_lines) + len(kept_auto) > max_lines
            or sum(len(ln) for _, ln in agent_lines)
            + sum(len(ln) for _, ln in kept_auto)
            > max_chars
        ) and kept_auto:
            kept_auto.pop(0)  # remove oldest auto-captured
            removed += 1

        if removed == 0:
            # All auto lines kept but still over budget — trim agent
            # lines from the top (oldest)
            all_lines = lines
            while len(all_lines) > max_lines or len('\n'.join(all_lines)) > max_chars:
                all_lines.pop(0)
                removed += 1

            if removed > 0:
                new_content = '\n'.join(all_lines)
                with self._lock:
                    self.sections['extracted_values'] = ScratchPadSection(
                        key='extracted_values',
                        content=new_content,
                        last_updated_round=ev.last_updated_round,
                    )
            return removed

        # Rebuild from kept entries in original order
        kept_indices = {i for i, _ in agent_lines} | {i for i, _ in kept_auto}
        new_lines = [line for i, line in enumerate(lines) if i in kept_indices]
        new_content = '\n'.join(new_lines)

        with self._lock:
            self.sections['extracted_values'] = ScratchPadSection(
                key='extracted_values',
                content=new_content,
                last_updated_round=ev.last_updated_round,
            )

        return removed

    def auto_resolve_open_questions(self) -> int:
        """Remove open_questions whose answers appear in extracted_values.

        Uses keyword overlap: if >=50% of a question's key terms (words >3
        chars) appear in extracted_values, the question is considered resolved.

        Returns the number of questions resolved.
        """
        ev = self.read_section('extracted_values')
        oq = self.read_section('open_questions')
        if not ev or not oq:
            return 0

        ev_lower = ev.lower()
        lines = [
            ln.strip().lstrip('- ')
            for ln in oq.strip().split('\n')
            if ln.strip() and ln.strip() != '-'
        ]
        if not lines:
            return 0

        min_term_length = 3
        match_threshold = 0.5

        still_open: list[str] = []
        resolved = 0
        for q in lines:
            # Extract key terms (words longer than 3 chars, skip stopwords)
            key_terms = [w for w in q.lower().split() if len(w) > min_term_length]
            if key_terms:
                matches = sum(1 for t in key_terms if t in ev_lower)
                if matches / len(key_terms) >= match_threshold:
                    resolved += 1
                    continue
            still_open.append(q)

        if resolved > 0:
            new_content = '\n'.join(f'- {q}' for q in still_open) if still_open else ''
            oq_section = self.sections.get('open_questions')
            last_round = oq_section.last_updated_round if oq_section else 0
            with self._lock:
                self.sections['open_questions'] = ScratchPadSection(
                    key='open_questions',
                    content=new_content,
                    last_updated_round=last_round,
                )
            if self._progress_tracker is not None:
                self._progress_tracker.record_event(
                    'open_question_resolved',
                    last_round,
                    detail=f'auto-resolved {resolved} question(s)',
                )

        return resolved


# Progress event tracking — richer stagnation detection


class ProgressEvent(BaseModel):
    """A single progress event emitted during execution."""

    event_type: str
    round_num: int
    weight: float = 1.0
    detail: str = ''


PROGRESS_WEIGHTS: dict[str, float] = {
    'open_question_resolved': 3.0,
    'hypothesis_updated': 2.0,
    'new_value_extracted': 1.5,
    'document_identified': 1.0,
    'tool_result_processed': 0.5,
}


class ProgressTracker(BaseModel):
    """Lightweight progress event tracker with weighted scoring.

    Thread-safe via internal lock.  Intended to be shared between
    the executor and scratch pad for implicit event emission.
    """

    events: list[ProgressEvent] = Field(default_factory=list)
    _lock: threading.Lock = PrivateAttr(default_factory=threading.Lock)
    _reads_since_last_write: int = PrivateAttr(default=0)
    _last_write_round: int = PrivateAttr(default=-1)

    def record_event(
        self,
        event_type: str,
        round_num: int,
        detail: str = '',
    ) -> None:
        """Record a progress event with auto-weight lookup."""
        weight = PROGRESS_WEIGHTS.get(event_type, 0.5)
        with self._lock:
            self.events.append(
                ProgressEvent(
                    event_type=event_type,
                    round_num=round_num,
                    weight=weight,
                    detail=detail,
                )
            )

    def record_read(self) -> None:
        """Track a scratch pad read (read_section or read_all)."""
        with self._lock:
            self._reads_since_last_write += 1

    def record_write(self, round_num: int) -> None:
        """Reset read counter on any scratch pad write."""
        with self._lock:
            self._reads_since_last_write = 0
            self._last_write_round = round_num

    def is_read_stagnating(self, threshold: int = 5) -> bool:
        """True if reads-without-writes exceeds threshold."""
        return self._reads_since_last_write >= threshold

    def has_progress_since(self, round_num: int) -> bool:
        """True if any events were recorded after the given round."""
        return any(e.round_num > round_num for e in self.events)


# ---------------------------------------------------------------------------
# Notes — free-form markdown workspace (replaces StructuredScratchPad tool)
# ---------------------------------------------------------------------------


class Notes:
    """Free-form notes.md file wrapper.

    The model writes prose directly; no sections, no schema.
    The first 2k chars are rendered into context every round.
    """

    def __init__(self, workspace_dir: str) -> None:
        self._path = Path(workspace_dir) / 'notes.md'
        self._path.parent.mkdir(parents=True, exist_ok=True)

    def write(self, content: str) -> None:
        self._path.write_text(content, encoding='utf-8')

    def append(self, content: str) -> None:
        existing = self.read()
        separator = '\n\n' if existing else ''
        self._path.write_text(existing + separator + content, encoding='utf-8')

    def read(self) -> str:
        if not self._path.exists():
            return ''
        return self._path.read_text(encoding='utf-8')

    def read_cap(self, max_chars: int = 2000) -> str:
        text = self.read()
        if not text:
            return ''
        if len(text) <= max_chars:
            return text
        return (
            text[:max_chars]
            + f'\n\n... [notes.md truncated — {len(text)} total chars. Use notes(action="read") to see all.]'
        )

    @property
    def path(self) -> str:
        return str(self._path)


# ---------------------------------------------------------------------------
# FactsStore — structured key-value facts table (distinct from Notes)
# ---------------------------------------------------------------------------


class FactsStore:
    """Structured key-value facts table.

    Survives context truncation because it is re-injected every round.
    Renders as a markdown table. Use for numbers, amounts, dates, names, IDs.
    """

    def __init__(self) -> None:
        self._facts: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def record(
        self, field: str, value: str, source_id: str, round_num: int = 0
    ) -> None:
        with self._lock:
            self._facts[field] = {
                'value': value,
                'source_id': source_id,
                'round_num': round_num,
            }

    def to_table(self) -> str:
        with self._lock:
            if not self._facts:
                return ''
            rows = ['| Field | Value | Source |', '|-------|-------|--------|']
            for field, data in self._facts.items():
                val = str(data['value']).replace('|', '\\|')
                src = str(data['source_id']).replace('|', '\\|')
                field_escaped = field.replace('|', '\\|')
                rows.append(f'| {field_escaped} | {val} | {src} |')
            return '\n'.join(rows)

    def count(self) -> int:
        with self._lock:
            return len(self._facts)

    def get(self, field: str) -> dict[str, Any] | None:
        with self._lock:
            return self._facts.get(field)

    def all_facts(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return dict(self._facts)


# Sub-agent models — budget slicing, specs, and results


class SubAgentBudgetSlice(BaseModel):
    """Budget carved from parent's remaining allocation for a sub-agent."""

    max_tool_rounds: int
    max_mcp_calls: int
    max_llm_calls: int
    timeout_seconds: int


class SubAgentSpec(BaseModel):
    """Specification for a single sub-agent in a parallel fan-out."""

    goal: str
    inputs: list[Any] = Field(default_factory=list)
    skill_hints: list[str] = Field(
        default_factory=list,
        description='Skill paths to pre-load (e.g. "excel/excel")',
    )
    eval_metric_ids: list[str] = Field(
        default_factory=list,
        description='Parent metric IDs this sub-agent is responsible for',
    )
    budget_fraction: float = Field(
        default=0.0,
        description='Fraction of remaining parent budget (0 = auto-split)',
    )


class SubAgentResult(BaseModel):
    """Result from a completed sub-agent, including promoted scratch pad values."""

    goal: str
    success: bool
    output: Any = None
    error: str | None = None
    promoted_values: dict[str, str] = Field(
        default_factory=dict,
        description='Key-value pairs promoted from sub-agent scratch pad to parent',
    )
    evaluation_passed: bool | None = Field(
        default=None,
        description='Result of sub-rubric self-evaluation (None if skipped)',
    )


# Final task result (agent-runtime → orchestrator)


class TaskResult(BaseModel):
    task_id: str
    status: str = TaskStatus.COMPLETED
    output: Any = None
    error: str | None = None
    plan: PlanOutput | None = None
    step_results: list[StepResult] = Field(default_factory=list)
    budget_exceeded: bool = Field(
        default=False,
        description='True when execution stopped early due to budget limits',
    )
    partial_result: PartialResult | None = Field(
        default=None,
        description='Structured partial result when task cannot be fully completed',
    )
    completed_at: datetime = Field(default_factory=datetime.utcnow)
