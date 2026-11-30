"""Executor type definitions — context and state dataclasses."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.schemas.types import (
    CallBudget,
    EvidenceEntry,
    FactsStore,
    Notes,
    PlanOutput,
    ProgressTracker,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
    UnresolvedGap,
)
from app.services.agent.executor.citation_registry import CitationRegistry
from app.services.agent.executor.information_needs import InformationNeedsRegistry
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


# ---------------------------------------------------------------------------
# ExecutionState — split into focused sub-dataclasses
# ---------------------------------------------------------------------------


@dataclass
class OutputState:
    """Tracks the agent's final and intermediate outputs."""

    final_output: Any = None
    last_tool_output: Any = None
    sufficiency_bounces: int = 0
    budget_exceeded: bool = False
    replan_requested: bool = False


@dataclass
class CallTrackingState:
    """Tracks tool call counts and budget consumption."""

    seen_tool_calls: dict[str, Any] = field(default_factory=dict)
    repeat_counts: dict[str, int] = field(default_factory=dict)
    retrievals_since_last_write: int = 0
    mcp_calls: int = 0
    cheap_calls_used: int = 0
    expensive_calls_used: int = 0
    sub_agent_counter: dict = field(default_factory=lambda: {'count': 0})
    metadata_leak_rejections: int = 0
    citation_rejections: int = 0
    # Track whether the agent has called task-level data tools before doing
    # retrieval searches.  Prevents the common anti-pattern of burning MCP
    # budget on broad RAG searches when the answer is in task comments.
    has_checked_task_data: bool = False
    task_data_nudge_sent: bool = False
    # Total retrieval calls (never resets) + consecutive low-relevance misses.
    # Used to detect fruitless retrieval-as-a-strategy spirals where the agent
    # reformulates queries (bypassing exact-match dedup) but keeps getting
    # low-scoring results.
    total_retrieval_calls: int = 0
    consecutive_low_relevance: int = 0
    # Retrieval spiral enforcement: how many times the spiral nudge has
    # fired.  After _RETRIEVAL_SPIRAL_HARD_BLOCK_FIRES, retrieval tools
    # are blocked entirely and the agent is forced to synthesize.
    retrieval_spiral_fires: int = 0
    # Early-answer checkpoint: fires at most once per execution.
    early_answer_fired: bool = False
    prev_extracted_count: int = 0
    # Dynamic budget cap: once True, max_tool_rounds has been reduced.
    budget_capped: bool = False
    # Consecutive search_conversation_history calls that returned no results.
    # Used to circuit-break futile search loops.
    consecutive_search_failures: int = 0
    # Total search_conversation_history calls (never resets).  Caps the
    # absolute number of searches to prevent spirals where successful
    # searches get evicted and trigger more searches.
    total_search_calls: int = 0


@dataclass
class EvidenceState:
    """Evidence ledger and citation chunk registry."""

    step_ledger_entries: list[EvidenceEntry] = field(default_factory=list)
    step_ledger_gaps: list[UnresolvedGap] = field(default_factory=list)
    chunk_registry: dict[str, dict] = field(default_factory=dict)
    citation_registry: CitationRegistry = field(default_factory=CitationRegistry)


@dataclass
class CacheState:
    """Caches for deduplicating expensive tool calls."""

    python_call_cache: dict[str, Any] = field(default_factory=dict)
    download_call_cache: dict[str, Any] = field(default_factory=dict)
    python_opened_paths: set[str] = field(default_factory=set)
    # Retrieval cache keyed on normalized query text.  Prevents the agent
    # from re-issuing the same query across different (hallucinated) org IDs.
    retrieval_cache: dict[str, Any] = field(default_factory=dict)
    # Per-task materialization cache: content_hash → summary.  Avoids
    # redundant Haiku summarisation calls when the same chunk appears
    # across multiple retrieval rounds within a single execution.
    materialization_cache: dict[str, str] = field(default_factory=dict)
    # Cached Docling auto-extraction results keyed by download call_key.
    # Ensures download cache hits return the augmented content, not just
    # the raw metadata dict.
    docling_extract_cache: dict[str, str] = field(default_factory=dict)


@dataclass
class CircuitBreakerState:
    """Per-tool error tracking and disabling."""

    tool_error_streak: dict[str, list[str]] = field(default_factory=dict)
    disabled_tools: set[str] = field(default_factory=set)
    disabled_this_round: set[str] = field(default_factory=set)
    consecutive_unproductive: int = 0
    # Cumulative transient error count per tool (timeouts, rate limits, etc.).
    # Resets to zero on a successful call — cold-shard warmup is inherently
    # temporary and should not accumulate toward permanent tool disablement.
    transient_error_count: dict[str, int] = field(default_factory=dict)


@dataclass
class AsyncState:
    """Tracks async tool polling and creation rounds."""

    async_poll_counts: dict[str, int] = field(default_factory=dict)
    async_create_rounds: dict[str, int] = field(default_factory=dict)


@dataclass
class ExecutionState:
    """Mutable state accumulated during the execution loop.

    Composed of focused sub-dataclasses for clarity:
    - ``output`` — final/intermediate output tracking
    - ``calls`` — tool call counts and budget tracking
    - ``evidence`` — evidence ledger and citation registry
    - ``cache`` — deduplication caches for expensive operations
    - ``circuit_breaker`` — per-tool error tracking
    - ``async_state`` — async tool polling
    """

    output: OutputState = field(default_factory=OutputState)
    calls: CallTrackingState = field(default_factory=CallTrackingState)
    evidence: EvidenceState = field(default_factory=EvidenceState)
    cache: CacheState = field(default_factory=CacheState)
    circuit_breaker: CircuitBreakerState = field(default_factory=CircuitBreakerState)
    async_state: AsyncState = field(default_factory=AsyncState)
    information_needs: InformationNeedsRegistry = field(
        default_factory=InformationNeedsRegistry
    )

    # Context degradation: set to True after conversation truncation.
    # Used to gate destructive scratch pad writes (write_section /
    # replace_section on extracted_values) that could destroy data
    # when the agent is operating with incomplete context.
    context_truncated: bool = False

    # Remaining top-level fields (progress, context management, skills)
    last_checkpointed_count: int = 0
    last_nudge_rounds: dict[str, int] = field(default_factory=dict)
    pinned_skills: list[str] = field(default_factory=list)
    progress_tracker: ProgressTracker = field(default_factory=ProgressTracker)
    replan_fire_counts: dict[str, int] = field(default_factory=dict)
    pending_uploads: list[dict] = field(default_factory=list)
    _retrieval_quality_warned: bool = False

    # --- New context-engineering tiers ---
    # notes: free-form prose workspace (notes.md on disk)
    # facts: structured key-value facts table
    notes: Notes | None = None
    facts: FactsStore = field(default_factory=FactsStore)
