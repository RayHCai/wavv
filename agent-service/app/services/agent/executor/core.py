"""Core executor — autonomous single-loop execution.

This module contains the public ``execute()`` function, extracted from the
monolithic ``executor.py``.  Helper functions are imported from sibling
submodules; the execution logic is otherwise identical to the original.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from typing import Any

from app.core.constants import ToolName
from app.schemas.types import (
    BudgetExhaustedError,
    CallBudget,
    ExecutionBudget,
    PlanOutput,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
)
from app.services.agent.context_assembler import (
    format_resource_ids as _format_resource_ids,
)
from app.services.agent.core_api_client import (
    TaskCancelledException,
    get_core_api_client,
)
from app.services.agent.json_utils import extract_json_object
from app.services.agent.llm_utils import (
    _strip_parsed,
    get_client,
    has_budget,
    system_with_cache,
)
from app.services.agent.observability import AgentTracer
from app.services.agent.tools import mcp_client

from .checks import (
    _build_async_pairs,
    _check_replan_triggers,
    _check_scratch_pad_sufficiency_guard,
    _check_sufficiency,
    _classify_error,
    _extract_async_id,
    _maybe_amend_plan,
)
from .constants import (
    _ASYNC_MAX_POLLS,
    _CHECKPOINT_INTERVAL,
    _COST_AWARENESS_PROMPT,
    _DOWNLOAD_URL_TOOL_PATTERNS,
    _ERROR_CIRCUIT_BREAKER_THRESHOLD,
    _EVIDENCE_TOOL_NAME,
    _HUMAN_INPUT_TOOL_NAME,
    _INSPECT_RETRIEVALS_TOOL_NAME,
    _LOOKUP_SKILL_TOOL_NAME,
    _MATERIALIZATION_THRESHOLD,
    _MAX_METADATA_LEAK_REJECTIONS,
    _MAX_PLAN_AMENDMENTS,
    _NUDGE_COOLDOWN,
    _NUDGE_IDLE_ROUNDS,
    _PLAN_ALIGNMENT_INTERVAL,
    _RETRIEVAL_TOOL_NAMES,
    _RETRIEVAL_WITHOUT_WRITE_THRESHOLD,
    _SCRATCH_PAD_TOOL_NAME,
    _SEARCH_HISTORY_TOOL_NAME,
    _SPIRAL_REPEAT_THRESHOLD,
    _SUBMIT_OUTPUT_TOOL_NAME,
    _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
)
from .context import (
    _build_eviction_stubs,
    _compress_old_tool_results,
    _detect_progress_nudge,
    _extract_plan_phase,
    _format_resolved_context,
    _truncate_conversation_messages,
)
from .dispatch import (
    build_tool_schemas,
    dispatch_mcp_batch_sync,
    dispatch_tool,
    get_tool_cost_tier,
    is_empty_tool_output,
    materialize_tool_result,
    summarize_large_output,
)
from .evidence import (
    _finalize_citations_from_registry,
    _process_evidence_action,
    _register_and_inject_chunk_headers,
    _register_web_source,
)
from .history import (
    _save_step_conversation,
    _search_conversation_history,
)
from .recovery import (
    _is_valid_json,
    _recover_json_output,
    ensure_output_defaults,
)
from .streaming import _stream_llm_call
from .types import ExecutionContext, ExecutionState

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Retrieval preview helper — used by inspect_retrievals tool
# ---------------------------------------------------------------------------


def _format_retrieval_preview(raw_output: Any, max_chunks: int = 5) -> str:
    """Format a compact preview of retrieval results for the agent."""
    try:
        data = raw_output
        if isinstance(data, list):
            # MCP content blocks: find first text block
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)

        chunks = data.get('chunks', []) if isinstance(data, dict) else []
        lines = []
        for chunk in chunks[:max_chunks]:
            cid = chunk.get('chunk_id', '?')[:12]
            doc = chunk.get('original_filename', '?')
            page = chunk.get('page_number', '?')
            section = chunk.get('section_header', '')
            jurisdiction = chunk.get('jurisdiction', '')
            entity = chunk.get('entity_name', '')
            content_preview = chunk.get('content', '')[:150].replace('\n', ' ')
            meta_parts = [f'doc={doc}', f'page={page}']
            if section:
                meta_parts.append(f'section={section}')
            if jurisdiction:
                meta_parts.append(f'jurisdiction={jurisdiction}')
            if entity:
                meta_parts.append(f'entity={entity}')
            score = chunk.get('score', chunk.get('relevance_score', ''))
            if score:
                meta_parts.append(f'score={score}')
            lines.append(
                f'  [{cid}] {" | ".join(meta_parts)}\n    {content_preview}...'
            )
        if len(chunks) > max_chunks:
            lines.append(f'  ... and {len(chunks) - max_chunks} more chunks')
        return '\n'.join(lines) if lines else '  (no chunks)'
    except Exception:
        return '  (unable to parse retrieval result)'


def _count_retrieval_chunks(raw_output: Any) -> int:
    """Count the number of chunks in a retrieval result (0 for errors)."""
    try:
        data = raw_output
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get('type') == 'text':
                    data = json.loads(item['text'])
                    break
        elif isinstance(data, str):
            data = json.loads(data)
        return len(data.get('chunks', [])) if isinstance(data, dict) else 0
    except Exception:
        return 0


# ---------------------------------------------------------------------------
# Initialization helpers — extracted from execute() for clarity
# ---------------------------------------------------------------------------


def _build_execution_context(
    plan: PlanOutput,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    mcp_tools: list[dict] | None,
    call_budget: CallBudget | None,
    parent_span: Any | None,
    download_manifest: Any | None,
    scratch_pad: StructuredScratchPad | None,
    workspace_dir: str | None,
) -> ExecutionContext:
    """Bundle all immutable execution parameters into an ExecutionContext."""
    _async_get_tools, _async_create_tools = _build_async_pairs(mcp_tools)

    system = skill.instructions + _COST_AWARENESS_PROMPT
    _static_system_blocks = system_with_cache(system)

    return ExecutionContext(
        plan=plan,
        task=task,
        skill=skill,
        tracer=tracer,
        mcp_tools=mcp_tools,
        call_budget=call_budget,
        download_manifest=download_manifest,
        scratch_pad=scratch_pad,
        workspace_dir=workspace_dir,
        parent_span=parent_span,
        max_tool_rounds=plan.budget.max_tool_rounds,
        execution_timeout=plan.budget.timeout_seconds,
        max_mcp_calls=plan.budget.max_mcp_calls,
        context_budget=plan.budget.context_budget_chars,
        tool_result_limit=plan.budget.tool_result_limit,
        execute_max_tokens=plan.budget.execute_max_tokens,
        checkpoint_interval=_CHECKPOINT_INTERVAL,
        tool_schemas=build_tool_schemas(skill.allowed_tools, mcp_tools),
        async_get_tools=_async_get_tools,
        async_create_tools=_async_create_tools,
        static_system_blocks=_static_system_blocks,
        exec_model=skill.resolve_model('execute'),
        deadline=time.monotonic() + plan.budget.timeout_seconds,
    )


def _build_initial_messages(
    ctx: ExecutionContext,
    prior_attempt_output: Any | None,
    evaluator_feedback: str | None,
    python_opened_paths: set[str],
) -> list[dict[str, Any]]:
    """Build the initial conversation messages for the executor."""
    plan = ctx.plan
    task = ctx.task
    skill = ctx.skill
    scratch_pad = ctx.scratch_pad

    user_parts: list[str] = []

    # Resolved context preamble (FIRST so LLM sees it before anything else)
    resolved_ctx = _format_resolved_context(
        ctx.download_manifest, python_opened_paths=python_opened_paths
    )
    if resolved_ctx:
        user_parts.append(resolved_ctx)

    # Conversation history for multi-turn chat
    conv_history = task.input_context.pop('conversation_history', None)
    if conv_history:
        recent_turns = conv_history[-2:]
        history_parts = [
            '## Prior Conversation (recent)\n\n'
            'This task is part of an ongoing conversation. '
            'Below are the most recent prior turns for context:\n'
        ]
        for turn in recent_turns:
            history_parts.append(
                f'**User:** {turn["prompt"]}\n\n**Assistant:** {turn["response"]}'
            )
        user_parts.append('\n\n---\n\n'.join(history_parts))

    # Plan text (or plan-as-you-go instruction)
    if plan.plan_text:
        user_parts.append(
            '## Execution Plan\n\n'
            'Follow this strategy to complete the task. Use your judgment on '
            'what tools to call and when. The plan is a strategy, not a '
            'checklist — if early results already answer the question, produce '
            'your output immediately rather than executing remaining steps. '
            'When you have gathered all needed information, produce the final '
            'output as a JSON object.\n\n' + plan.plan_text
        )
    else:
        user_parts.append(
            '## Task Execution\n\n'
            'Analyze the task below and plan your approach. As your FIRST '
            'action, briefly outline your strategy (what tools to use, what '
            'information to gather, and how to produce the final output). '
            'Then execute that strategy.\n\n'
            'When you have gathered all needed information, produce the '
            'final output as a JSON object.'
        )

    # Task description and context
    user_parts.append(
        f'Task description: {task.task_description}\n'
        f'Input context: {task.input_context}'
    )

    # Context resource IDs for the agent to resolve via MCP tools
    resource_id_text = _format_resource_ids(task.input_context)
    if resource_id_text:
        user_parts.append(resource_id_text)

    # Scratch pad
    if scratch_pad is not None:
        sp_summary = scratch_pad.to_summary()
        if sp_summary and sp_summary != '(scratch pad is empty)':
            user_parts.append(
                '## Scratch Pad (AUTHORITATIVE)\n\n'
                'Your working notes from prior attempts. The '
                'extracted_values section is authoritative: if it '
                'contains data for a field, use it directly in your '
                'output — do NOT re-run retrievals to confirm values '
                'already recorded here.\n\n' + sp_summary
            )

    # Evaluator feedback for retry with same plan
    if evaluator_feedback:
        ev_count = 0
        if scratch_pad is not None:
            ev_count = scratch_pad.extracted_values_count()
        user_parts.append(
            '## RETRY ATTEMPT — FOCUS ON EVALUATOR FEEDBACK\n\n'
            '**This is a retry attempt.** You already have data in your '
            f'scratch pad ({ev_count} extracted values). Review the '
            'evaluator feedback below and address the specific issues.\n\n'
            f'Evaluator feedback:\n{evaluator_feedback}'
        )
    elif prior_attempt_output is not None:
        sp_count = scratch_pad.extracted_values_count() if scratch_pad else 0
        user_parts.append(
            '## RETRY ATTEMPT — SKIP RESEARCH\n\n'
            '**This is a retry attempt.** You already have substantial data '
            f'from the prior attempt ({sp_count} extracted values). '
            'Do NOT repeat research.\n\n'
            'Proceed DIRECTLY to assembling and emitting your final JSON output '
            'using the scratch pad as your data source.'
        )

    # Output schema requirement
    if skill.output_schema:
        user_parts.append(
            '## Output requirement\n\n'
            'When you have gathered all needed information, your FINAL text '
            'response MUST be a valid JSON object matching the required output '
            'schema. Do NOT output prose, commentary, or partial results — '
            'output ONLY the JSON object. Write it directly as your message '
            'text — do NOT use python3 or bash to construct it.\n\n'
            f'Required schema:\n```json\n{json.dumps(skill.output_schema, indent=2)}\n```'
        )

    return [
        {
            'role': 'user',
            'content': [
                {
                    'type': 'text',
                    'text': '\n\n'.join(user_parts),
                    'cache_control': {'type': 'ephemeral'},
                }
            ],
        }
    ]


def _init_state(
    plan: PlanOutput,
    scratch_pad: StructuredScratchPad | None,
) -> ExecutionState:
    """Create the initial mutable ExecutionState and pre-load skills."""
    state = ExecutionState()

    # Pre-load skills from planner's skill_load_order
    if plan.skill_load_order:
        from app.services.agent.skills import load_folder as _load_folder

        for skill_ref in plan.skill_load_order:
            parts = skill_ref.split('/', 1)
            folder = parts[0]
            selected = [parts[1]] if len(parts) > 1 else None
            try:
                content = _load_folder(
                    folder,
                    all_skills=(selected is None),
                    selected_skills=selected,
                )
                if content:
                    state.pinned_skills.append(content)
                    logger.info(
                        'Pre-loaded skill from plan: %s (%d chars)',
                        skill_ref,
                        len(content),
                    )
            except Exception:
                logger.warning('Failed to pre-load skill: %s', skill_ref, exc_info=True)

    # Wire up progress tracker
    if scratch_pad is not None:
        scratch_pad.set_progress_tracker(state.progress_tracker)

    return state


# ---------------------------------------------------------------------------
# Public API — Autonomous single-loop execution
# ---------------------------------------------------------------------------


def execute(  # noqa: PLR0915
    plan: PlanOutput,
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    parent_span: Any | None = None,
    prior_attempt_output: Any | None = None,
    download_manifest: Any | None = None,
    scratch_pad: StructuredScratchPad | None = None,
    workspace_dir: str | None = None,
    evaluator_feedback: str | None = None,
) -> tuple[Any, bool, bool]:
    """Execute the plan autonomously in a single continuous conversation.

    The agent receives the plan text and task context, then runs tool calls
    in a loop until it decides it's done (produces a text response with no
    tool calls), budget is exceeded, or a replanning trigger fires.

    Returns ``(final_output, budget_exceeded, replan_requested)``.
    """
    # ---- Build context and state -------------------------------------------
    ctx = _build_execution_context(
        plan,
        task,
        skill,
        tracer,
        mcp_tools,
        call_budget,
        parent_span,
        download_manifest,
        scratch_pad,
        workspace_dir,
    )
    state = _init_state(plan, scratch_pad)

    # Local aliases for the loop (keeps the existing code unchanged)
    budget: ExecutionBudget = skill.execution_budget
    budget_exceeded = False
    replan_requested = False
    step_number = 1

    _chunk_registry = state.evidence.chunk_registry
    _citation_registry = state.evidence.citation_registry
    max_tool_rounds = ctx.max_tool_rounds
    execution_timeout = ctx.execution_timeout
    max_mcp_calls = ctx.max_mcp_calls
    context_budget = ctx.context_budget
    tool_result_limit = ctx.tool_result_limit
    execute_max_tokens = ctx.execute_max_tokens
    reasoning_summary_limit = 8_000

    checkpoint_interval = ctx.checkpoint_interval
    error_cb_threshold = _ERROR_CIRCUIT_BREAKER_THRESHOLD

    tool_schemas = ctx.tool_schemas
    _async_get_tools = ctx.async_get_tools
    _async_create_tools = ctx.async_create_tools
    _static_system_blocks = ctx.static_system_blocks
    exec_model = ctx.exec_model
    deadline = ctx.deadline

    python_opened_paths = state.cache.python_opened_paths
    messages = _build_initial_messages(
        ctx, prior_attempt_output, evaluator_feedback, python_opened_paths
    )

    final_output: Any = None
    _output_accepted = False  # set when submit_output succeeds
    last_tool_output: Any = None
    _seen_tool_calls = state.calls.seen_tool_calls
    _repeat_counts = state.calls.repeat_counts
    _mcp_calls = state.calls.mcp_calls
    step_ledger_entries = state.evidence.step_ledger_entries
    step_ledger_gaps = state.evidence.step_ledger_gaps
    sub_agent_counter = state.calls.sub_agent_counter
    python_call_cache = state.cache.python_call_cache
    download_call_cache = state.cache.download_call_cache
    _retrieval_cache = state.cache.retrieval_cache
    _materialization_cache = state.cache.materialization_cache
    _pending_uploads = state.pending_uploads

    from app.services.agent.tools.http_utils import CircuitBreaker as _CircuitBreaker

    _web_search_breaker = _CircuitBreaker(threshold=3)
    _last_checkpointed_count = state.last_checkpointed_count
    _last_nudge_rounds = state.last_nudge_rounds
    _pinned_skills = state.pinned_skills
    _cheap_calls_used = state.calls.cheap_calls_used
    _expensive_calls_used = state.calls.expensive_calls_used
    _sufficiency_bounces = state.output.sufficiency_bounces

    _async_poll_counts = state.async_state.async_poll_counts
    _async_create_rounds = state.async_state.async_create_rounds

    _tool_error_streak = state.circuit_breaker.tool_error_streak
    _disabled_tools = state.circuit_breaker.disabled_tools
    _disabled_this_round = state.circuit_breaker.disabled_this_round

    _consecutive_unproductive = state.circuit_breaker.consecutive_unproductive
    progress_tracker = state.progress_tracker

    _replan_fire_counts = state.replan_fire_counts

    try:
        for round_num in range(max_tool_rounds):
            if time.monotonic() > deadline:
                logger.warning(
                    'Execution exceeded wall-clock timeout (%.0fs) — returning partial result',
                    execution_timeout,
                )
                break

            # Reset per-round state
            _disabled_this_round.clear()

            # ---- Plan step injection (with optional plan amendment) -----
            if (
                round_num > 0
                and round_num % _PLAN_ALIGNMENT_INTERVAL == 0
                and plan.plan_text
            ):
                phase_text = None
                # Attempt lightweight plan amendment if budget allows
                if len(plan.amendments) < _MAX_PLAN_AMENDMENTS:
                    phase_text = _maybe_amend_plan(
                        plan,
                        scratch_pad,
                        round_num,
                        max_tool_rounds,
                        call_budget,
                        tracer,
                    )
                if phase_text is None:
                    phase_text = _extract_plan_phase(
                        plan.plan_text, round_num, max_tool_rounds
                    )
                if phase_text:
                    # Replace the previous plan alignment message instead of
                    # accumulating them — saves context window tokens.
                    _alignment_content = (
                        f'[Plan alignment check — round {round_num + 1}/'
                        f'{max_tool_rounds}]\n{phase_text}'
                    )
                    _replaced = False
                    for _i in range(len(messages) - 1, 0, -1):
                        _mc = messages[_i].get('content', '')
                        if isinstance(_mc, str) and _mc.startswith(
                            '[Plan alignment check'
                        ):
                            messages[_i] = {
                                'role': 'user',
                                'content': _alignment_content,
                            }
                            _replaced = True
                            break
                    if not _replaced:
                        messages.append({'role': 'user', 'content': _alignment_content})

            # ---- Progressive tool result compression -------------------------
            # Compress large tool results from old rounds BEFORE measuring
            # context size.  Full content remains in JSONL checkpoints and
            # is recoverable via search_conversation_history.
            _compress_old_tool_results(messages, round_num, keep_recent=5)

            # ---- Context window management ----------------------------------
            # Proactive truncation: trim at 40% of budget to avoid sending
            # ever-growing message histories on every API call.  The hard
            # limit at 100% is a safety net.
            msg_size = sum(len(json.dumps(m, default=str)) for m in messages)
            soft_threshold = int(context_budget * 0.6)
            if msg_size > soft_threshold:
                # Save full conversation before truncating
                if workspace_dir:
                    try:
                        _last_checkpointed_count = _save_step_conversation(
                            workspace_dir,
                            step_number,
                            'autonomous-execution',
                            messages,
                            last_saved_count=_last_checkpointed_count,
                        )
                    except Exception:
                        logger.warning(
                            'Failed to save conversation before truncation',
                            exc_info=True,
                        )
                # Target: keep messages at ~40% of budget after trim
                target_budget = int(context_budget * 0.4)
                messages, _, dropped_rounds = _truncate_conversation_messages(
                    messages, target_budget
                )

                # Build eviction stubs from dropped rounds so the model
                # has deterministic recovery keys for evicted tool calls.
                eviction_stubs = _build_eviction_stubs(dropped_rounds)

                # Inject truncation notice after the first user message
                # (only if not already present from a prior truncation)
                has_truncation_notice = any(
                    isinstance(m.get('content'), str)
                    and 'Earlier conversation was truncated' in m['content']
                    for m in messages[1:3]
                )
                if len(messages) > 1 and not has_truncation_notice:
                    notice_parts = [
                        'NOTE: Earlier conversation was truncated to fit '
                        'the context window.',
                    ]
                    if eviction_stubs:
                        notice_parts.append(
                            'The following tool calls were evicted:\n' + eviction_stubs
                        )
                    # Surface scratch pad extracted_values inline so the
                    # model doesn't lose the connection between its data
                    # and the current task after truncation.
                    if scratch_pad and scratch_pad.extracted_values_count() > 0:
                        _ev_text = scratch_pad.read_section('extracted_values')
                        notice_parts.append(
                            'DATA ALREADY COLLECTED (use directly — do not '
                            're-retrieve):\n' + _ev_text[:2000]
                        )
                    notice_parts.append(
                        'Use search_conversation_history to recover '
                        'evicted results. Data listed above is '
                        'authoritative — use it directly without '
                        're-verification.'
                    )
                    messages.insert(
                        1,
                        {
                            'role': 'user',
                            'content': '\n\n'.join(notice_parts),
                        },
                    )

            # ---- Build system blocks (cached static — never changes) --------
            # Dynamic content (pinned skills, budget warnings) is injected as
            # user messages instead of system blocks to keep the
            # system + tools prefix stable for prompt caching.
            system_blocks: list[dict[str, Any]] = list(_static_system_blocks)

            dynamic_parts: list[str] = []
            if _pinned_skills:
                dynamic_parts.append(
                    '# Discovered Skills (pinned mid-execution)\n\n'
                    + '\n\n---\n\n'.join(_pinned_skills)
                )
            if call_budget is not None and call_budget.at_warning_threshold:
                _cheap_remaining = plan.budget.cheap_call_budget - _cheap_calls_used
                _expensive_remaining = (
                    plan.budget.expensive_call_budget - _expensive_calls_used
                )
                dynamic_parts.append(
                    f'BUDGET WARNING: You have {call_budget.remaining} LLM calls '
                    f'remaining (cheap tools: {_cheap_remaining}, expensive tools: '
                    f'{_expensive_remaining}). Produce output with available information '
                    'rather than performing additional searches. Set '
                    'requires_human_review: true for any gaps.'
                )
            if dynamic_parts:
                _dynamic_msg = '\n\n'.join(dynamic_parts)
                # Replace or append a dynamic-context user message so it
                # doesn't accumulate across rounds.
                _dyn_tag = '[Dynamic context]'
                _dyn_replaced = False
                for _i in range(len(messages) - 1, 0, -1):
                    _mc = messages[_i].get('content', '')
                    if isinstance(_mc, str) and _mc.startswith(_dyn_tag):
                        messages[_i] = {
                            'role': 'user',
                            'content': f'{_dyn_tag}\n{_dynamic_msg}',
                        }
                        _dyn_replaced = True
                        break
                if not _dyn_replaced:
                    messages.append(
                        {'role': 'user', 'content': f'{_dyn_tag}\n{_dynamic_msg}'}
                    )

            # ---- LLM call ---------------------------------------------------
            # When the task requested streaming AND the agent task is wired
            # to core-api, use messages.stream() and forward incremental
            # content_delta / tool_use events to the core-api SSE endpoint.
            # Otherwise fall back to a single non-streaming create() call.
            # Sub-agent invocations are excluded so they don't push events
            # under their parent's agent_task_id.
            _streaming_enabled = bool(
                getattr(task, 'streaming', True)
                and task.agent_task_id
                and task.auth_token
                and not task.input_context.get('is_sub_agent')
                and get_core_api_client().is_configured
            )

            if round_num == 0:
                logger.info(
                    'Streaming: enabled=%s | agent_task_id=%s auth=%s '
                    'sub_agent=%s configured=%s',
                    _streaming_enabled,
                    bool(task.agent_task_id),
                    bool(task.auth_token),
                    task.input_context.get('is_sub_agent', False),
                    get_core_api_client().is_configured,
                )

            if _streaming_enabled:
                response = _stream_llm_call(
                    model=exec_model,
                    max_tokens=execute_max_tokens,
                    system=system_blocks,
                    tools=tool_schemas,
                    messages=messages,
                    task=task,
                )
            else:
                response = get_client().messages.create(
                    model=exec_model,
                    max_tokens=execute_max_tokens,
                    system=system_blocks,
                    tools=tool_schemas,
                    messages=messages,
                )

            if call_budget is not None:
                call_budget.consume()

            tracer.llm_call(
                model=exec_model,
                prompt=messages,
                response=[_strip_parsed(b) for b in response.content],
                name='execute',
                parent=parent_span,
                usage=response.usage,
            )

            # ---- Truncation guard -------------------------------------------
            # When the LLM hits max_tokens mid-generation, tool_use blocks may
            # have empty or partial input.  Detect this and feed an error back
            # so the agent can retry with shorter output.
            if response.stop_reason == 'max_tokens':
                logger.warning(
                    'LLM response truncated (stop_reason=max_tokens) at round %d',
                    round_num + 1,
                )
                # Check for any tool_use blocks with empty input — these are
                # the truncated ones that would silently fail.
                _has_broken_tool_calls = any(
                    block.type == 'tool_use' and not block.input
                    for block in response.content
                )
                if _has_broken_tool_calls:
                    # Append the (truncated) assistant response so the
                    # conversation stays valid, then inject a user-side
                    # error message and let the agent retry.
                    messages.append(
                        {
                            'role': 'assistant',
                            'content': [_strip_parsed(b) for b in response.content],
                        }
                    )
                    # Build tool_result stubs for every tool_use block so the
                    # API contract is satisfied (each tool_use needs a result).
                    _trunc_results: list[dict] = [
                        {
                            'type': 'tool_result',
                            'tool_use_id': block.id,
                            'content': (
                                'ERROR: Your previous response was truncated '
                                '(hit output token limit) and this tool call '
                                'had empty input. Break your work into smaller '
                                'steps — e.g. call update_evidence with '
                                'individual findings instead of generating a '
                                'large code block.'
                            ),
                            'is_error': True,
                        }
                        for block in response.content
                        if block.type == 'tool_use'
                    ]
                    messages.append({'role': 'user', 'content': _trunc_results})
                    continue

            # ---- Process response blocks ------------------------------------
            tool_results: list[dict] = []
            tool_calls_summary: list[dict] = []
            has_tool_use = False
            _pending_mcp: list[tuple[Any, str]] = []

            for block in response.content:
                if block.type == 'tool_use':
                    has_tool_use = True

                    # --- Circuit breaker: skip disabled tools ---
                    if block.name in _disabled_tools:
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    f'TOOL_DISABLED: `{block.name}` has been disabled '
                                    f'after {error_cb_threshold} consecutive identical '
                                    'errors. This tool will not be called again in '
                                    'this execution. Use alternative tools or produce '
                                    'output with available data.'
                                ),
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'BLOCKED: circuit breaker',
                            }
                        )
                        continue

                    # --- Evidence recording tool (handled locally) ---
                    if block.name == _EVIDENCE_TOOL_NAME:
                        action = block.input.get('action')
                        if action == 'batch':
                            batch_items = block.input.get('entries', [])
                            results: list[str] = []
                            for item_input in batch_items:
                                result_text, _ = _process_evidence_action(
                                    item_input,
                                    step_number,
                                    skill,
                                    step_ledger_entries,
                                    step_ledger_gaps,
                                    citation_registry=_citation_registry,
                                )
                                results.append(result_text)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'Batch: {len(batch_items)} operations recorded.\n'
                                        + '\n'.join(results)
                                    ),
                                }
                            )
                        else:
                            result_text, is_err = _process_evidence_action(
                                block.input,
                                step_number,
                                skill,
                                step_ledger_entries,
                                step_ledger_gaps,
                                citation_registry=_citation_registry,
                            )
                            result_dict: dict[str, Any] = {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': result_text,
                            }
                            if is_err:
                                result_dict['is_error'] = True
                            tool_results.append(result_dict)
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'{action}: {block.input.get("field_path", block.input.get("document_ref", ""))}',
                            }
                        )
                        continue

                    # --- Submit output tool (structured output capture) ---
                    if block.name == _SUBMIT_OUTPUT_TOOL_NAME:
                        import re as _re

                        from pydantic import ValidationError as _ValErr

                        from app.schemas.types import AgentOutput as _AgentOutput

                        try:
                            _validated = _AgentOutput.model_validate(block.input)

                            # Reject output with leaked chunk metadata.
                            # Headers now use [N] markers instead of chunk_id=,
                            # so any raw chunk_id= is a clear leak indicator.
                            _has_metadata_leak = bool(
                                _re.search(
                                    r'chunk_id=[0-9a-fA-F]',
                                    _validated.output_text,
                                )
                            )
                            if (
                                _has_metadata_leak
                                and state.calls.metadata_leak_rejections
                                < _MAX_METADATA_LEAK_REJECTIONS
                            ):
                                state.calls.metadata_leak_rejections += 1
                                _leak_msg = (
                                    'VALIDATION_ERROR: output_text contains raw '
                                    'chunk metadata (chunk_id=). Use only the '
                                    'pre-assigned [N] citation markers shown in '
                                    'chunk headers. Never include chunk_id, '
                                    'score, or Source: lines in output_text.'
                                )
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': _leak_msg,
                                        'is_error': True,
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': 'VALIDATION_ERROR (leaked metadata)',
                                    }
                                )
                                logger.info(
                                    'submit_output rejected for leaked metadata '
                                    '(attempt %d/%d)',
                                    state.calls.metadata_leak_rejections,
                                    _MAX_METADATA_LEAK_REJECTIONS,
                                )
                                continue

                            final_output = _validated.model_dump()
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': 'Output accepted.',
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'accepted ({len(_validated.output_text)} chars)',
                                }
                            )
                            logger.info(
                                'submit_output accepted (%d chars, %d citations, %d docs)',
                                len(_validated.output_text),
                                len(_validated.citations),
                                len(_validated.output_docs),
                            )
                            _output_accepted = True
                        except _ValErr as _ve:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'VALIDATION_ERROR: {_ve}',
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'VALIDATION_ERROR',
                                }
                            )
                        continue

                    # --- Scratch pad tool (handled locally) ---
                    if block.name == _SCRATCH_PAD_TOOL_NAME:
                        sp_action = block.input.get('action')
                        sp_section = block.input.get('section', '')
                        sp_content = block.input.get('content', '')

                        if sp_action == 'write_section' and scratch_pad is not None:
                            scratch_pad.write_section(sp_section, sp_content, round_num)
                            state.calls.retrievals_since_last_write = 0
                            result_text = f'Section "{sp_section}" written ({len(sp_content)} chars).'
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'result': result_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': result_text,
                                }
                            )

                        elif sp_action == 'replace_section' and scratch_pad is not None:
                            scratch_pad.replace_section(
                                sp_section, sp_content, round_num
                            )
                            state.calls.retrievals_since_last_write = 0
                            result_text = f'Section "{sp_section}" replaced ({len(sp_content)} chars).'
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'result': result_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': result_text,
                                }
                            )

                        elif sp_action == 'append_section' and scratch_pad is not None:
                            scratch_pad.append_section(
                                sp_section, sp_content, round_num
                            )
                            state.calls.retrievals_since_last_write = 0
                            total = len(scratch_pad.read_section(sp_section))
                            result_text = (
                                f'Appended to "{sp_section}" ({total} chars total).'
                            )
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'result': result_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': result_text,
                                }
                            )

                        elif sp_action == 'read_section':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.read_section(sp_section)
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'content': sp_text},
                                parent=parent_span,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': sp_text
                                    or f'(section "{sp_section}" is empty)',
                                }
                            )

                        elif sp_action == 'read_all':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.to_summary()
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tracer.tool_call(
                                tool='scratch_pad',
                                inputs=block.input,
                                output={'content': sp_text},
                                parent=parent_span,
                            )
                            _ev_count = (
                                scratch_pad.extracted_values_count()
                                if scratch_pad
                                else 0
                            )
                            _trust_note = ''
                            if _ev_count > 0:
                                _trust_note = (
                                    f'\n\n[{_ev_count} extracted values recorded '
                                    f'above. These values answer your task — '
                                    f'produce your final JSON output using them. '
                                    f'Do NOT re-retrieve.]'
                                )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        (sp_text or '(scratch pad is empty)')
                                        + _trust_note
                                    ),
                                }
                            )

                        # Legacy compatibility: support old write/append/read actions
                        elif sp_action == 'write' and scratch_pad is not None:
                            scratch_pad.write_section(
                                'current_hypothesis', sp_content, round_num
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Written ({len(sp_content)} chars).',
                                }
                            )
                        elif sp_action == 'append' and scratch_pad is not None:
                            scratch_pad.append_section(
                                'current_hypothesis', sp_content, round_num
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Appended ({len(sp_content)} chars).',
                                }
                            )
                        elif sp_action == 'read':
                            if scratch_pad is not None:
                                sp_text = scratch_pad.to_summary()
                            elif scratch_pad is not None:
                                sp_text = scratch_pad.read()
                            else:
                                sp_text = ''
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': sp_text or '(scratch pad is empty)',
                                }
                            )

                        else:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'Unknown scratch_pad action: {sp_action}',
                                    'is_error': True,
                                }
                            )

                        tool_calls_summary.append(
                            {'tool': block.name, 'result': f'{sp_action}: {sp_section}'}
                        )
                        continue

                    # --- Conversation history search tool (handled locally) ---
                    if block.name == _SEARCH_HISTORY_TOOL_NAME:
                        if workspace_dir:
                            search_result = _search_conversation_history(
                                workspace_dir=workspace_dir,
                                query=block.input.get('query', ''),
                                step_number=block.input.get('step_number'),
                                role=block.input.get('role'),
                                tool_name=block.input.get('tool_name'),
                                summarize=block.input.get('summarize', False),
                                call_budget=call_budget,
                                tracer=tracer,
                            )
                        else:
                            search_result = (
                                'Conversation history storage is not available.'
                            )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': search_result,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': search_result[:200],
                            }
                        )
                        continue

                    # --- Inspect past retrievals (handled locally) ---
                    if block.name == _INSPECT_RETRIEVALS_TOOL_NAME:
                        _ir_filter = block.input.get('query_filter', '').lower()
                        _ir_entries: list[str] = []
                        for _ir_idx, (_ir_q, _ir_res) in enumerate(
                            _retrieval_cache.items()
                        ):
                            if _ir_filter and _ir_filter not in _ir_q:
                                continue
                            # Build a compact chunk preview
                            _ir_chunks_preview = _format_retrieval_preview(
                                _ir_res, max_chunks=5
                            )
                            _ir_entries.append(
                                f'[{_ir_idx}] query="{_ir_q}"\n{_ir_chunks_preview}'
                            )
                        _ir_result = (
                            '\n\n'.join(_ir_entries)
                            if _ir_entries
                            else 'No retrievals found in this session.'
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _ir_result,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'{len(_ir_entries)} retrievals listed',
                            }
                        )
                        continue

                    # --- Skill lookup tool (handled locally — pins to system prompt) ---
                    if block.name == _LOOKUP_SKILL_TOOL_NAME:
                        from app.services.agent.skills import (
                            lookup_skill as _lookup_skill,
                        )

                        _lq = block.input.get('query', '')
                        _skill_content = _lookup_skill(_lq)
                        tracer.tool_call(
                            tool=_LOOKUP_SKILL_TOOL_NAME,
                            inputs=block.input,
                            output={'content': _skill_content[:500]},
                            parent=parent_span,
                        )
                        if _skill_content:
                            # Pin discovered skill into system prompt for future rounds
                            _pinned_skills.append(_skill_content)
                            _pin_msg = (
                                f'Skill pinned to your instructions ({len(_skill_content)} chars). '
                                'This guidance is now part of your system prompt and will '
                                'persist for the rest of this execution — you do not need to '
                                'call lookup_skill for this topic again.'
                            )
                            logger.info(
                                'Pinned skill to system prompt: query=%r, %d chars',
                                _lq[:80],
                                len(_skill_content),
                            )
                        else:
                            _pin_msg = 'No matching skill found.'
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _pin_msg,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'pinned: {_lq[:100]}'
                                if _skill_content
                                else f'not found: {_lq[:100]}',
                            }
                        )
                        continue

                    # --- Human-In-the-Loop tool (handled locally, BLOCKING) ---
                    # Pauses the executor until the user replies via the
                    # core-api HIL endpoints (or the timeout elapses). The
                    # actual SSE broadcast to the user is handled by core-api;
                    # the agent only sees the final reply.
                    if block.name == _HUMAN_INPUT_TOOL_NAME:
                        _hil_question = block.input.get('question', '')
                        _hil_options = block.input.get('options') or None
                        _hil_context = block.input.get('context') or None
                        _hil_timeout = block.input.get('timeout_seconds') or 300

                        _hil_metadata: dict | None = None
                        if _hil_context:
                            _hil_metadata = {'context': _hil_context}

                        # Sub-agents can't safely block on a user reply because
                        # they share the parent's agent_task_id; surface a clear
                        # error so the LLM falls back to producing a partial.
                        if (
                            not task.agent_task_id
                            or not task.auth_token
                            or task.input_context.get('is_sub_agent')
                            or not get_core_api_client().is_configured
                        ):
                            _hil_msg = (
                                'HIL_UNAVAILABLE: human_input is not available '
                                'in this run (sub-agent or core-api not '
                                'configured). Proceed with available '
                                'information and record any gaps.'
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': _hil_msg,
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'BLOCKED: HIL unavailable',
                                }
                            )
                            continue

                        try:
                            _hil_result = get_core_api_client().request_human_input(
                                agent_task_id=task.agent_task_id,
                                auth_token=task.auth_token,
                                question=_hil_question,
                                options=_hil_options,
                                metadata=_hil_metadata,
                                timeout_seconds=float(_hil_timeout),
                            )
                        except Exception as _hil_exc:
                            logger.warning(
                                'HIL request failed for task %s: %s',
                                task.task_id,
                                _hil_exc,
                                exc_info=True,
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'HIL_ERROR: {_hil_exc}',
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {'tool': block.name, 'result': 'HIL_ERROR'}
                            )
                            continue

                        _hil_status = _hil_result.get('status')
                        if _hil_status == 'resolved':
                            _hil_reply = _hil_result.get('response', '')
                            _hil_text = (
                                f'USER_REPLY: {_hil_reply}'
                                if _hil_reply
                                else 'USER_REPLY: (empty)'
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': _hil_text,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'reply: {_hil_reply[:120]}',
                                }
                            )
                        elif _hil_status == 'timeout':
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        'HIL_TIMEOUT: The user did not respond '
                                        'within the requested window. Proceed with '
                                        'sensible defaults or return a partial '
                                        'result describing what is missing.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'TIMEOUT',
                                }
                            )
                        else:
                            _hil_err = _hil_result.get('error', 'unknown')
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': f'HIL_ERROR: {_hil_err}',
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'ERROR: {_hil_err}',
                                }
                            )

                        tracer.tool_call(
                            tool=_HUMAN_INPUT_TOOL_NAME,
                            inputs=block.input,
                            output={'status': _hil_status},
                            parent=parent_span,
                        )
                        continue

                    # --- Sub-agent budget guard ---
                    if block.name in (
                        ToolName.SPAWN_SUB_AGENT,
                        ToolName.SPAWN_SUB_AGENTS,
                    ):
                        _agent_count = 1
                        if block.name == ToolName.SPAWN_SUB_AGENTS:
                            _agent_count = len(block.input.get('agents', []))
                        if (
                            sub_agent_counter['count'] + _agent_count
                            > budget.max_sub_agents
                        ):
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'ERROR: max_sub_agents limit ({budget.max_sub_agents}) '
                                        'exceeded. Set requires_human_review: true in your output '
                                        'and return a partial result.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'ERROR: max_sub_agents limit exceeded',
                                }
                            )
                            continue
                        sub_agent_counter['count'] += _agent_count

                    # --- Per-execution MCP call safety net ---
                    if mcp_client.is_mcp_tool(block.name):
                        _mcp_calls += 1
                        if _mcp_calls > max_mcp_calls:
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'MCP CALL LIMIT: You have made {max_mcp_calls} '
                                        'MCP calls. Proceed with the information '
                                        'you already have. Set requires_human_review: true for '
                                        'any gaps.'
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': 'BLOCKED: MCP call limit exceeded',
                                }
                            )
                            continue

                    # --- Duplicate tool call detection ---
                    _call_key = f'{block.name}:{json.dumps(block.input, sort_keys=True, default=str)}'
                    if _call_key in _seen_tool_calls:
                        _repeat_counts[_call_key] = _repeat_counts.get(_call_key, 1) + 1
                        _rcount = _repeat_counts[_call_key]

                        # Hard spiral break — stop re-issuing; force
                        # the model to use scratch pad or produce output.
                        if _rcount >= _SPIRAL_REPEAT_THRESHOLD:
                            logger.warning(
                                'Spiral break for %s (repeat #%d)',
                                block.name,
                                _rcount,
                            )
                            _sp_ev_count = (
                                scratch_pad.extracted_values_count()
                                if scratch_pad is not None
                                else 0
                            )
                            if _sp_ev_count > 0:
                                _spiral_action = (
                                    f'Action required: Call scratch_pad(action="read_all") '
                                    f'— your extracted_values section has {_sp_ev_count} '
                                    f'value(s). Produce your final output NOW using '
                                    f'scratch pad data.'
                                )
                            else:
                                # Scratch pad is empty — surface the cached
                                # result summary so the agent can still produce
                                # output without re-retrieving.
                                _cached_result = _seen_tool_calls.get(_call_key)
                                _cached_preview = (
                                    str(_cached_result)[:2000]
                                    if _cached_result is not None
                                    else ''
                                )
                                _spiral_action = (
                                    f'Action required: The first call already returned '
                                    f'the data you need. Use it directly to produce '
                                    f'your final output NOW via submit_output.\n\n'
                                    f'Cached result preview:\n{_cached_preview}'
                                )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        f'SPIRAL DETECTED: You have called {block.name} with '
                                        f'identical arguments {_rcount} times. The result has '
                                        f'not changed. STOP re-issuing this call.\n\n'
                                        + _spiral_action
                                    ),
                                    'is_error': True,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': f'SPIRAL_BREAK (repeat #{_rcount})',
                                }
                            )
                            continue

                        cached = _seen_tool_calls[_call_key]
                        logger.info(
                            'Returning cached result for duplicate %s call',
                            block.name,
                        )
                        output_str = str(cached)
                        # Use a larger limit for cache hits so the model
                        # gets enough data to avoid re-calling.
                        _cache_excerpt_limit = min(tool_result_limit * 2, 24_000)
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    '[Cached — this exact tool call was already executed. '
                                    'If the data you need is in your scratch_pad '
                                    'extracted_values, use it directly instead of '
                                    're-calling.]\n\n'
                                    + summarize_large_output(
                                        output_str, _cache_excerpt_limit
                                    )
                                ),
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'[cached] {summarize_large_output(output_str, reasoning_summary_limit)}',
                            }
                        )
                        continue

                    # --- Dispatch: defer MCP tools for parallel batching ---
                    if mcp_client.is_mcp_tool(block.name):
                        # Manifest intercept: skip download-URL fetch for cached docs
                        if download_manifest is not None:
                            _mcp_inner = mcp_client.strip_mcp_prefix(block.name)
                            if any(
                                p in _mcp_inner for p in _DOWNLOAD_URL_TOOL_PATTERNS
                            ):
                                _doc_id_val = (
                                    block.input.get('document_id')
                                    or block.input.get('documentId')
                                    or block.input.get('id')
                                )
                                if _doc_id_val:
                                    from pathlib import Path as _Path_m

                                    _manifest_hit = download_manifest.get(_doc_id_val)
                                    if _manifest_hit is None:
                                        for _em in download_manifest.entries.values():
                                            if (
                                                _em.document_id == _doc_id_val
                                                and _Path_m(_em.path).exists()
                                            ):
                                                _manifest_hit = _em
                                                break
                                    if (
                                        _manifest_hit is not None
                                        and _Path_m(_manifest_hit.path).exists()
                                    ):
                                        logger.info(
                                            'Manifest intercept for %s (doc_id=%s) → %s',
                                            block.name,
                                            _doc_id_val,
                                            _manifest_hit.path,
                                        )
                                        _intercept_content = (
                                            f'File already available at {_manifest_hit.path!r}. '
                                            f'The document was downloaded previously.\n'
                                            f'path: {_manifest_hit.path}\n'
                                            f'filename: {_manifest_hit.filename}\n'
                                            f'size_bytes: {_manifest_hit.size_bytes}\n'
                                            f'Do NOT call download_file — '
                                            f'use the path above directly.'
                                        )
                                        tool_results.append(
                                            {
                                                'type': 'tool_result',
                                                'tool_use_id': block.id,
                                                'content': _intercept_content,
                                            }
                                        )
                                        tool_calls_summary.append(
                                            {
                                                'tool': block.name,
                                                'result': f'[manifest-intercept] {_manifest_hit.path}',
                                            }
                                        )
                                        _mcp_calls -= (
                                            1  # intercept; call never happened
                                        )
                                        continue
                        # --- Async poll limiter ---
                        _mcp_inner_name = mcp_client.strip_mcp_prefix(block.name)
                        if _mcp_inner_name in _async_get_tools:
                            _poll_id = _extract_async_id(block.input)
                            if _poll_id:
                                _poll_key = f'{_mcp_inner_name}:{_poll_id}'
                                _poll_count = _async_poll_counts.get(_poll_key, 0)
                                _create_round = _async_create_rounds.get(_poll_id)

                                # Block if polling in the same round as creation
                                if (
                                    _create_round is not None
                                    and _create_round == round_num
                                ):
                                    tool_results.append(
                                        {
                                            'type': 'tool_result',
                                            'tool_use_id': block.id,
                                            'content': (
                                                'TOO EARLY: The async operation was just created this '
                                                'round. Do at least one other useful tool call before '
                                                'polling. The operation needs time to complete.'
                                            ),
                                            'is_error': True,
                                        }
                                    )
                                    tool_calls_summary.append(
                                        {
                                            'tool': block.name,
                                            'result': 'BLOCKED: poll too early (same round as create)',
                                        }
                                    )
                                    _mcp_calls -= 1
                                    continue

                                # Block after max polls
                                if _poll_count >= _ASYNC_MAX_POLLS:
                                    tool_results.append(
                                        {
                                            'type': 'tool_result',
                                            'tool_use_id': block.id,
                                            'content': (
                                                f'STOP POLLING: You have already polled '
                                                f'{_mcp_inner_name} for ID {_poll_id} '
                                                f'{_poll_count} times. The result is not '
                                                f'available. Record a gap via update_evidence '
                                                f'and move on to the next phase of your plan.'
                                            ),
                                            'is_error': True,
                                        }
                                    )
                                    tool_calls_summary.append(
                                        {
                                            'tool': block.name,
                                            'result': f'BLOCKED: max polls ({_poll_count}) for {_poll_id}',
                                        }
                                    )
                                    _mcp_calls -= 1
                                    continue

                                _async_poll_counts[_poll_key] = _poll_count + 1

                        # --- Retrieval cache: deduplicate by query text ---
                        _rc_inner = mcp_client.strip_mcp_prefix(block.name)
                        if _rc_inner in (
                            'retrieve_internal',
                            'retrieve_external',
                            'retrieve_pm',
                        ):
                            _rc_query = block.input.get('query', '').strip().lower()
                            if _rc_query and _rc_query in _retrieval_cache:
                                logger.info(
                                    'Retrieval cache hit for query=%r (tool=%s)',
                                    _rc_query[:80],
                                    block.name,
                                )
                                _rc_cached = _retrieval_cache[_rc_query]
                                _rc_chunk_count = _count_retrieval_chunks(_rc_cached)
                                if _rc_chunk_count > 0:
                                    # Previous call succeeded with data —
                                    # show preview and direct to scratch_pad.
                                    _rc_preview = _format_retrieval_preview(
                                        _rc_cached, max_chunks=8
                                    )
                                    _rc_msg = (
                                        '[Cached — a retrieval with this query was '
                                        'already executed. Your scratch_pad '
                                        'extracted_values is authoritative — if it '
                                        'already contains the values you need, use '
                                        'them directly.]\n\n'
                                        'Chunk preview:\n' + _rc_preview
                                    )
                                else:
                                    # Previous call returned zero chunks —
                                    # repeating the same query won't help.
                                    _rc_msg = (
                                        '[Cached — this exact query was already '
                                        'executed and returned no results. Do NOT '
                                        'retry this query. Use structurally '
                                        'different search terms (different '
                                        'keywords, synonyms, or a rephrased '
                                        'query) to find the information.]'
                                    )
                                tool_results.append(
                                    {
                                        'type': 'tool_result',
                                        'tool_use_id': block.id,
                                        'content': _rc_msg,
                                    }
                                )
                                tool_calls_summary.append(
                                    {
                                        'tool': block.name,
                                        'result': f'[retrieval-cache] {_rc_query[:60]}',
                                    }
                                )
                                _mcp_calls -= 1  # undo increment — not a real call
                                continue

                        _pending_mcp.append((block, _call_key))
                        continue

                    # --- Download cache check ---
                    if (
                        block.name == ToolName.DOWNLOAD
                        and _call_key in download_call_cache
                    ):
                        logger.info('download_file cache hit')
                        output = download_call_cache[_call_key]
                        _seen_tool_calls[_call_key] = output
                        last_tool_output = output
                        output_str = str(output)
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': (
                                    '[Cache hit — identical download_file call '
                                    'already ran]\n\n'
                                    + summarize_large_output(
                                        output_str, tool_result_limit
                                    )
                                ),
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': summarize_large_output(
                                    output_str, reasoning_summary_limit
                                ),
                            }
                        )
                        continue

                    # --- Python cache check ---
                    if block.name == ToolName.PYTHON:
                        _py_code = block.input.get('code', '') or block.input.get(
                            'script', ''
                        )
                        _py_hash = hashlib.sha256(_py_code.encode()).hexdigest()
                        if _py_hash in python_call_cache:
                            logger.info('python3 cache hit')
                            output = python_call_cache[_py_hash]
                            _seen_tool_calls[_call_key] = output
                            last_tool_output = output
                            output_str = str(output)
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block.id,
                                    'content': (
                                        '[Cache hit — identical script already ran]\n\n'
                                        + summarize_large_output(
                                            output_str, tool_result_limit
                                        )
                                    ),
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': block.name,
                                    'result': summarize_large_output(
                                        output_str, reasoning_summary_limit
                                    ),
                                }
                            )
                            continue

                    # --- Scratch-pad sufficiency guard (advisory) ---
                    _sp_cost_tier = get_tool_cost_tier(block.name)
                    _sp_guard_msg = _check_scratch_pad_sufficiency_guard(
                        block.name,
                        scratch_pad,
                        plan,
                        _sp_cost_tier,
                    )
                    if _sp_guard_msg:
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': _sp_guard_msg,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': 'SUFFICIENCY_HINT: consider submit_output',
                            }
                        )
                        continue

                    # --- Dispatch non-MCP tools immediately (sequential) ---
                    try:
                        # Build sub-agent context for dispatch
                        from app.services.agent.sub_agent import (
                            slice_budget as _slice_budget,
                        )

                        _sub_ctx: dict[str, Any] = {
                            'budget_slice': _slice_budget(
                                plan.budget,
                                fraction=0.3,
                                remaining_rounds=max_tool_rounds - round_num,
                            ),
                            'parent_budget': plan.budget,
                            'remaining_rounds': max_tool_rounds - round_num,
                            'scratch_pad': scratch_pad,
                            'eval_criteria': plan.eval_criteria,
                            'pending_uploads': _pending_uploads,
                            'workspace_dir': workspace_dir,
                            'web_search_breaker': _web_search_breaker,
                        }

                        with tracer.tool_span(
                            block.name, block.input, parent=parent_span
                        ) as _ts:
                            output = dispatch_tool(
                                block.name,
                                block.input,
                                task=task,
                                mcp_tools=mcp_tools,
                                download_manifest=download_manifest,
                                _dispatch_ctx=_sub_ctx,
                            )
                            _ts.set_output(output)

                        # Don't cache empty results — allows retry/polling
                        if not is_empty_tool_output(output):
                            _seen_tool_calls[_call_key] = output
                        _tool_error_streak.pop(block.name, None)

                        # Emit progress events
                        progress_tracker.record_event(
                            'tool_result_processed',
                            round_num,
                            detail=block.name,
                        )

                        # Store result in download cache
                        if block.name == ToolName.DOWNLOAD:
                            download_call_cache[_call_key] = output
                            progress_tracker.record_event(
                                'document_identified',
                                round_num,
                                detail=block.input.get('filename', ''),
                            )

                        # Store result in python cache
                        if block.name == ToolName.PYTHON:
                            _py_code = block.input.get('code', '') or block.input.get(
                                'script', ''
                            )
                            python_call_cache[
                                hashlib.sha256(_py_code.encode()).hexdigest()
                            ] = output

                        # Track which manifest files this python3 call opened
                        if (
                            block.name == ToolName.PYTHON
                            and isinstance(output, dict)
                            and output.get('exit_code', 1) == 0
                            and download_manifest is not None
                        ):
                            _py_code = block.input.get('code', '') or block.input.get(
                                'script', ''
                            )
                            for _me in download_manifest.entries.values():
                                if _me.path in _py_code:
                                    python_opened_paths.add(_me.path)

                        # Register web sources in citation registry
                        if block.name == ToolName.WEB_SEARCH and isinstance(
                            output, dict
                        ):
                            for _wr in output.get('results', []):
                                _wu = _wr.get('url', '')
                                if _wu:
                                    _wn = _register_web_source(
                                        _wu,
                                        _citation_registry,
                                        title=_wr.get('title', ''),
                                        domain=_wr.get('domain', ''),
                                    )
                                    _wr['citation_marker'] = f'[{_wn}]'
                        elif (
                            block.name == ToolName.WEB_FETCH
                            and isinstance(output, dict)
                            and 'error' not in output
                        ):
                            _fu = output.get('url', '')
                            if _fu:
                                _fn = _register_web_source(
                                    _fu,
                                    _citation_registry,
                                    title=output.get('title', ''),
                                )
                                output['citation_marker'] = f'[{_fn}]'

                        last_tool_output = output
                        output_str = str(output)

                        # Materialize large results to workspace files
                        if (
                            workspace_dir
                            and len(output_str) > _MATERIALIZATION_THRESHOLD
                            and block.name
                            not in (
                                _SCRATCH_PAD_TOOL_NAME,
                                _SEARCH_HISTORY_TOOL_NAME,
                            )
                        ):
                            result_content, _mat_summary = materialize_tool_result(
                                content=output_str,
                                tool_name=block.name,
                                round_num=round_num,
                                workspace_dir=workspace_dir,
                                call_budget=call_budget,
                                tracer=tracer,
                                parent_span=parent_span,
                                task_description=task.task_description,
                                materialization_cache=_materialization_cache,
                            )
                        else:
                            result_content = summarize_large_output(
                                output_str, tool_result_limit
                            )
                            if len(output_str) > tool_result_limit:
                                result_content = (
                                    f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                                    f'showing first {tool_result_limit:,}]\n'
                                    + result_content
                                )

                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': result_content,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': summarize_large_output(
                                    output_str, reasoning_summary_limit
                                ),
                            }
                        )
                        # Success — reset error trackers for this tool
                        _tool_error_streak.pop(block.name, None)
                        state.circuit_breaker.transient_error_count.pop(
                            block.name, None
                        )
                    except Exception as exc:
                        tracer.tool_call(
                            tool=block.name,
                            inputs=block.input,
                            output=None,
                            error=str(exc),
                            parent=parent_span,
                        )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block.id,
                                'content': f'ERROR: {exc}',
                                'is_error': True,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': block.name,
                                'result': f'ERROR: {exc}',
                            }
                        )
                        # Circuit breaker: track consecutive identical errors
                        _err_msg = str(exc)
                        _err_class = _classify_error(_err_msg)
                        if _err_class == 'transient':
                            _t_count = state.circuit_breaker.transient_error_count
                            _t_count[block.name] = _t_count.get(block.name, 0) + 1
                            if (
                                _t_count[block.name]
                                >= _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD
                            ):
                                _disabled_tools.add(block.name)
                                logger.warning(
                                    'Circuit breaker tripped for %s after %d '
                                    'cumulative transient errors: %s',
                                    block.name,
                                    _t_count[block.name],
                                    _err_msg[:200],
                                )
                            else:
                                logger.info(
                                    'Transient error for %s (%d/%d) — not '
                                    'counting toward persistent circuit '
                                    'breaker: %s',
                                    block.name,
                                    _t_count[block.name],
                                    _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
                                    _err_msg[:200],
                                )
                        else:
                            _streak = _tool_error_streak.get(block.name, [])
                            if _streak and _streak[-1] == _err_msg:
                                _streak.append(_err_msg)
                            else:
                                _streak = [_err_msg]
                            _tool_error_streak[block.name] = _streak
                            if len(_streak) >= error_cb_threshold:
                                _disabled_tools.add(block.name)
                                logger.warning(
                                    'Circuit breaker tripped for %s after %d '
                                    'identical persistent errors: %s',
                                    block.name,
                                    len(_streak),
                                    _err_msg[:200],
                                )

                elif block.type == 'text':
                    final_output = block.text

            # --- Flush deferred MCP batch (parallel dispatch) ---
            if _pending_mcp:
                has_tool_use = True
                batch_calls = [(blk.name, blk.input, blk.id) for blk, _ in _pending_mcp]
                batch_keys = {blk.id: ck for blk, ck in _pending_mcp}
                batch_blocks = {blk.id: blk for blk, _ in _pending_mcp}

                batch_results = dispatch_mcp_batch_sync(
                    batch_calls,
                    task=task,
                    mcp_tools=mcp_tools,
                    download_manifest=download_manifest,
                )

                for block_id, raw_output, err in batch_results:
                    blk = batch_blocks[block_id]
                    ck = batch_keys[block_id]

                    if err is not None:
                        tracer.tool_call(
                            tool=blk.name,
                            inputs=blk.input,
                            output=None,
                            error=str(err),
                            parent=parent_span,
                        )

                        # --- Retrieval tool isolation ---
                        # Retrieval tools (retrieve_internal, retrieve_external,
                        # retrieve_pm) get special handling: return an empty
                        # result with a clear "source unavailable" warning so
                        # the model can still use results from other retrieval
                        # tools that succeeded, and immediately disable the
                        # failing tool to prevent retries.
                        _err_inner_name = mcp_client.strip_mcp_prefix(blk.name)
                        if _err_inner_name in _RETRIEVAL_TOOL_NAMES:
                            _disabled_tools.add(blk.name)
                            logger.warning(
                                'Retrieval tool %s failed — returning empty '
                                'result and disabling for this execution: %s',
                                blk.name,
                                str(err)[:200],
                            )
                            tool_results.append(
                                {
                                    'type': 'tool_result',
                                    'tool_use_id': block_id,
                                    'content': (
                                        f'{{"query": {blk.input.get("query", "")!r}, '
                                        f'"items": [], "chunks": [], '
                                        f'"metadata": {{"warning": '
                                        f'"This retrieval source ({_err_inner_name}) '
                                        f'is temporarily unavailable. Do NOT retry '
                                        f'this tool. Answer using the other retrieval '
                                        f'sources that succeeded. If no other sources '
                                        f'returned data, state that you could not '
                                        f'retrieve the information right now."}}}}'
                                    ),
                                    'is_error': False,
                                }
                            )
                            tool_calls_summary.append(
                                {
                                    'tool': blk.name,
                                    'result': f'RETRIEVAL_UNAVAILABLE: {err}',
                                }
                            )
                            continue

                        _skip_hint = ''
                        if scratch_pad and scratch_pad.extracted_values_count() > 0:
                            _skip_hint = (
                                ' Check your scratch_pad extracted_values '
                                '— you may already have the data you need.'
                            )
                        tool_results.append(
                            {
                                'type': 'tool_result',
                                'tool_use_id': block_id,
                                'content': (
                                    f'MCP_SKIPPED: Tool {blk.name} failed '
                                    f'({err}).{_skip_hint}'
                                ),
                                'is_error': False,
                            }
                        )
                        tool_calls_summary.append(
                            {
                                'tool': blk.name,
                                'result': f'SKIPPED_MCP: {err}',
                            }
                        )
                        # Circuit breaker: track consecutive identical MCP errors
                        _err_msg_mcp = str(err)
                        _err_class_mcp = _classify_error(_err_msg_mcp)
                        if _err_class_mcp == 'transient':
                            _t_count = state.circuit_breaker.transient_error_count
                            _t_count[blk.name] = _t_count.get(blk.name, 0) + 1
                            if (
                                _t_count[blk.name]
                                >= _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD
                            ):
                                _disabled_tools.add(blk.name)
                                logger.warning(
                                    'Circuit breaker tripped for MCP tool %s '
                                    'after %d cumulative transient errors: %s',
                                    blk.name,
                                    _t_count[blk.name],
                                    _err_msg_mcp[:200],
                                )
                            else:
                                logger.info(
                                    'Transient MCP error for %s (%d/%d) — not '
                                    'counting toward persistent circuit '
                                    'breaker: %s',
                                    blk.name,
                                    _t_count[blk.name],
                                    _TRANSIENT_CIRCUIT_BREAKER_THRESHOLD,
                                    _err_msg_mcp[:200],
                                )
                        else:
                            _streak_mcp = _tool_error_streak.get(blk.name, [])
                            if _streak_mcp and _streak_mcp[-1] == _err_msg_mcp:
                                _streak_mcp.append(_err_msg_mcp)
                            else:
                                _streak_mcp = [_err_msg_mcp]
                            _tool_error_streak[blk.name] = _streak_mcp
                            if len(_streak_mcp) >= error_cb_threshold:
                                _disabled_tools.add(blk.name)
                                logger.warning(
                                    'Circuit breaker tripped for MCP tool %s after '
                                    '%d identical persistent errors: %s',
                                    blk.name,
                                    len(_streak_mcp),
                                    _err_msg_mcp[:200],
                                )
                        continue

                    # Post-dispatch processing: caching
                    output = raw_output

                    # Index retrieval chunks + register in citation registry
                    _inner_name = mcp_client.strip_mcp_prefix(blk.name)
                    _skip_materialize = False
                    if _inner_name in (
                        'retrieve_internal',
                        'retrieve_external',
                        'retrieve_pm',
                    ):
                        # Count new vs already-known chunks before indexing
                        _pre_registry_size = len(_chunk_registry)
                        output = _register_and_inject_chunk_headers(
                            output,
                            _chunk_registry,
                            _citation_registry,
                        )
                        _new_chunk_count = len(_chunk_registry) - _pre_registry_size
                        if _new_chunk_count == 0:
                            _skip_materialize = True

                        # Populate retrieval cache for query-level dedup.
                        # Skip error dicts — transport failures and empty-
                        # after-retry results must NOT be cached so retries
                        # actually hit the index again.
                        _rc_q = blk.input.get('query', '').strip().lower()
                        if _rc_q and not is_empty_tool_output(output):
                            _retrieval_cache[_rc_q] = output

                        # Track retrieval rate for spiral detection
                        state.calls.retrievals_since_last_write += 1

                    tracer.tool_call(
                        tool=blk.name,
                        inputs=blk.input,
                        output=output,
                        parent=parent_span,
                    )

                    # Don't cache empty MCP results — allows retry/polling
                    if not is_empty_tool_output(output):
                        _seen_tool_calls[ck] = output
                    progress_tracker.record_event(
                        'tool_result_processed',
                        round_num,
                        detail=blk.name,
                    )
                    _tool_error_streak.pop(blk.name, None)
                    state.circuit_breaker.transient_error_count.pop(blk.name, None)
                    # Track async creation IDs for poll limiting
                    _batch_inner = mcp_client.strip_mcp_prefix(blk.name)
                    if _batch_inner in _async_create_tools and isinstance(
                        output, dict | str
                    ):
                        _created_id = None
                        if isinstance(output, dict):
                            _created_id = _extract_async_id(output) or output.get('id')
                        elif isinstance(output, str):
                            # Try to extract ID from string response
                            import re as _re_async

                            _id_match = _re_async.search(
                                r'["\']?(?:id|conversationId)["\']?\s*[:=]\s*["\']?([a-zA-Z0-9_-]+)',
                                output,
                            )
                            if _id_match:
                                _created_id = _id_match.group(1)
                        if _created_id:
                            _async_create_rounds[str(_created_id)] = round_num
                    last_tool_output = output
                    output_str = str(output)

                    # Materialize large MCP results to workspace files.
                    # Skip when all chunks were already in the registry —
                    # re-materializing duplicate data wastes a Haiku call.
                    _mat_summary = ''
                    if (
                        workspace_dir
                        and len(output_str) > _MATERIALIZATION_THRESHOLD
                        and not _skip_materialize
                    ):
                        result_content, _mat_summary = materialize_tool_result(
                            content=output_str,
                            tool_name=blk.name,
                            round_num=round_num,
                            workspace_dir=workspace_dir,
                            call_budget=call_budget,
                            tracer=tracer,
                            parent_span=parent_span,
                            task_description=task.task_description,
                            materialization_cache=_materialization_cache,
                        )
                    else:
                        result_content = summarize_large_output(
                            output_str, tool_result_limit
                        )
                        if len(output_str) > tool_result_limit:
                            result_content = (
                                f'[TRUNCATED: tool response was {len(output_str):,} chars, '
                                f'showing first {tool_result_limit:,}]\n'
                                + result_content
                            )

                    # Auto-populate scratch pad from materialized retrieval
                    # summaries so downstream guards (sufficiency, spiral
                    # break) have data to work with.
                    if (
                        _mat_summary
                        and _inner_name
                        in (
                            'retrieve_internal',
                            'retrieve_external',
                            'retrieve_pm',
                        )
                        and scratch_pad is not None
                    ):
                        scratch_pad.append_section(
                            'extracted_values',
                            _mat_summary,
                            round_num,
                        )
                        state.calls.retrievals_since_last_write = 0
                        logger.info(
                            'Auto-populated scratch pad extracted_values '
                            'from materialized %s summary (%d chars)',
                            blk.name,
                            len(_mat_summary),
                        )

                    tool_results.append(
                        {
                            'type': 'tool_result',
                            'tool_use_id': block_id,
                            'content': result_content,
                        }
                    )
                    tool_calls_summary.append(
                        {
                            'tool': blk.name,
                            'result': summarize_large_output(
                                output_str, reasoning_summary_limit
                            ),
                        }
                    )

                _pending_mcp.clear()

            # ---- Early exit after accepted submit_output ----
            # Once the agent has successfully submitted output, stop the
            # execution loop immediately. Continuing would cause plan
            # alignment checks to prompt the LLM for more work, leading
            # to repeated submit_output calls (spiraling).
            if _output_accepted:
                logger.info(
                    'submit_output accepted — terminating execution loop at round %d',
                    round_num + 1,
                )
                break

            if not has_tool_use:
                # Sufficiency gate: reject premature exit if output is incomplete
                _insufficiency = _check_sufficiency(
                    scratch_pad,
                    plan,
                    final_output,
                    _sufficiency_bounces,
                )
                if _insufficiency:
                    _sufficiency_bounces += 1
                    logger.info(
                        'Sufficiency gate rejected premature exit at round %d',
                        round_num + 1,
                    )
                    messages.append(
                        {
                            'role': 'assistant',
                            'content': [_strip_parsed(b) for b in response.content],
                        }
                    )
                    messages.append({'role': 'user', 'content': _insufficiency})
                    continue
                break

            # Feed tool results back into conversation
            messages.append(
                {
                    'role': 'assistant',
                    'content': [_strip_parsed(b) for b in response.content],
                }
            )
            messages.append({'role': 'user', 'content': tool_results})

            # Broadcast tool_result events so the UI sees progressive output
            # mirroring the assistant ↔ tool ping-pong. We only stream when
            # the task is configured for live streaming (skip sub-agents and
            # offline runs to avoid noise / mis-attribution).
            if (
                getattr(task, 'streaming', True)
                and task.agent_task_id
                and task.auth_token
                and not task.input_context.get('is_sub_agent')
                and get_core_api_client().is_configured
            ):
                _stream_client = get_core_api_client()
                for _tr in tool_results:
                    if not isinstance(_tr, dict):
                        continue
                    _content = _tr.get('content', '')
                    if isinstance(_content, list):
                        # Anthropic content blocks — flatten to text
                        _content = ''.join(
                            (b.get('text', '') if isinstance(b, dict) else str(b))
                            for b in _content
                        )
                    _content_str = str(_content)
                    _preview = _content_str[:1200]
                    _truncated = len(_content_str) > len(_preview)
                    try:
                        _stream_client.push_stream_event(
                            task.agent_task_id,
                            task.auth_token,
                            'tool_result',
                            {
                                'tool_use_id': _tr.get('tool_use_id'),
                                'is_error': bool(_tr.get('is_error')),
                                'content_preview': _preview,
                                'truncated': _truncated,
                                'round': round_num + 1,
                            },
                        )
                    except Exception:
                        # Best-effort — never let a streaming failure abort
                        # the executor.
                        logger.debug(
                            'Failed to push tool_result event',
                            exc_info=True,
                        )

            # ---- Mid-execution nudge detection ------------------------------
            nudge_msg = None

            # Priority 0: Disabled-tool notification (one-time, no cooldown)
            if _disabled_this_round:
                _unknown_tools_str = ', '.join(sorted(_disabled_this_round))
                nudge_msg = (
                    f'TOOL ERROR: The following tools have been permanently '
                    f'disabled due to repeated errors: {_unknown_tools_str}. '
                    f'Do NOT retry these tools. Continue your task using '
                    f'available tools or record the gap and move on.'
                )

            # Priority 1: Retrieval spiral — many retrievals without
            # writing to scratch pad signals the model is searching for
            # data it already has (possibly with varied queries).
            if (
                nudge_msg is None
                and state.calls.retrievals_since_last_write
                >= _RETRIEVAL_WITHOUT_WRITE_THRESHOLD
            ):
                _rswl = state.calls.retrievals_since_last_write
                nudge_msg = (
                    f'RETRIEVAL SPIRAL DETECTED: You have run {_rswl} '
                    f'retrieval queries since your last scratch_pad write. '
                    f'You are likely searching for data you already have.\n\n'
                    f'REQUIRED ACTION: Call scratch_pad(action="read_all") '
                    f'and check whether extracted_values already answers '
                    f'your question. If it does, produce your final output. '
                    f'If it genuinely does not, write what you need to '
                    f'open_questions and then search with a DIFFERENT '
                    f'strategy.'
                )
                # Reset so the nudge can fire again if the model ignores it
                state.calls.retrievals_since_last_write = 0

            # Consolidated progress nudge (idle stagnation OR sparse midpoint)
            if nudge_msg is None and (
                _last_nudge_rounds.get('progress', -_NUDGE_COOLDOWN) + _NUDGE_COOLDOWN
                <= round_num
            ):
                nudge_msg = _detect_progress_nudge(
                    round_num,
                    max_tool_rounds,
                    final_output,
                    _consecutive_unproductive,
                    _NUDGE_IDLE_ROUNDS,
                    time_remaining=deadline - time.monotonic(),
                )
                if nudge_msg:
                    _last_nudge_rounds['progress'] = round_num

            if nudge_msg:
                logger.info(
                    'Injecting nudge at round %d: %s',
                    round_num + 1,
                    nudge_msg[:100],
                )
                messages.append({'role': 'user', 'content': nudge_msg})

            # ---- Progress tracking (feeds the progress nudge detector) -----
            _made_progress = (
                progress_tracker.has_progress_since(round_num - 1)
                or final_output is not None
            )
            if _made_progress:
                _consecutive_unproductive = 0
            else:
                _consecutive_unproductive += 1

            # ---- Periodic scratch pad validation ---
            if scratch_pad is not None and (round_num + 1) % 5 == 0:
                sp_warnings = scratch_pad.validate_sections()
                for w in sp_warnings:
                    logger.info('Scratch pad validation: %s', w)

            # ---- Mid-execution checkpoint ---
            if (
                scratch_pad is not None
                and plan.checkpoint_interval > 0
                and round_num > 0
                and (round_num + 1) % plan.checkpoint_interval == 0
            ):
                from app.services.agent.checkpoint_evaluator import run_checkpoint

                _checkpoint = run_checkpoint(
                    task,
                    plan,
                    scratch_pad,
                    round_num,
                    max_tool_rounds,
                    call_budget,
                    tracer,
                )
                if _checkpoint and not _checkpoint.on_track:
                    _concerns = (
                        '; '.join(_checkpoint.concerns)
                        if _checkpoint.concerns
                        else 'trajectory unclear'
                    )
                    _suggestion = _checkpoint.suggestion or 'Reassess your approach.'
                    messages.append(
                        {
                            'role': 'user',
                            'content': (
                                f'CHECKPOINT (round {round_num + 1}/{max_tool_rounds}): '
                                f'Concerns: {_concerns}. Suggestion: {_suggestion}'
                            ),
                        }
                    )

            # ---- Replan trigger checking ---
            if plan.replan_triggers:
                fired_id = _check_replan_triggers(
                    plan.replan_triggers,
                    round_num,
                    scratch_pad if scratch_pad is not None else None,
                    messages,
                    _replan_fire_counts,
                )
                if fired_id:
                    logger.info(
                        'Replan trigger %s fired at round %d',
                        fired_id,
                        round_num + 1,
                    )
                    replan_requested = True
                    break

            # Periodic checkpoint
            if (round_num + 1) % checkpoint_interval == 0 and workspace_dir:
                try:
                    _last_checkpointed_count = _save_step_conversation(
                        workspace_dir,
                        step_number,
                        'autonomous-execution',
                        messages,
                        last_saved_count=_last_checkpointed_count,
                    )
                except Exception:
                    logger.warning(
                        'Failed to checkpoint conversation at round %d',
                        round_num + 1,
                        exc_info=True,
                    )

        # ---- Save final conversation ----------------------------------------
        if workspace_dir:
            try:
                _last_checkpointed_count = _save_step_conversation(
                    workspace_dir,
                    step_number,
                    'autonomous-execution',
                    messages,
                    last_saved_count=_last_checkpointed_count,
                )
            except Exception:
                logger.warning('Failed to save final conversation', exc_info=True)

        # ---- Capture self-generated plan for auditability -------------------
        # When no pre-plan was provided, extract the agent's strategy from
        # its first text response so TaskResult.plan is populated.
        if not plan.plan_text and messages:
            for _plan_msg in messages:
                if _plan_msg.get('role') != 'assistant':
                    continue
                _plan_content = _plan_msg.get('content', [])
                if isinstance(_plan_content, list):
                    for _plan_blk in _plan_content:
                        if (
                            isinstance(_plan_blk, dict)
                            and _plan_blk.get('type') == 'text'
                        ):
                            plan.plan_text = _plan_blk.get('text', '')[:2000]
                            break
                elif isinstance(_plan_content, str):
                    plan.plan_text = _plan_content[:2000]
                if plan.plan_text:
                    break

        # ---- Result extraction: prefer tool output over LLM narrative -------
        if final_output is None and last_tool_output is not None:
            final_output = str(last_tool_output)
        elif last_tool_output is not None:
            final_text = str(final_output) if final_output else ''
            if not _is_valid_json(final_text):
                tool_str = str(last_tool_output)
                if _is_valid_json(tool_str):
                    final_output = tool_str

        # Parse JSON strings into dicts
        if isinstance(final_output, str) and _is_valid_json(final_output):
            import contextlib

            with contextlib.suppress(ValueError, TypeError):
                final_output = json.loads(extract_json_object(final_output))

        # ---- Critique-revise cycle -------------------------------------------
        # Run a generate→critique→revise cycle on the output before evaluation.
        if isinstance(final_output, dict) and has_budget(call_budget, 3):
            from app.services.agent.output_refiner import critique_and_revise

            final_output = critique_and_revise(
                final_output,
                task,
                plan,
                scratch_pad,
                call_budget,
                tracer,
            )

        # ---- Citation finalization (registry-driven) -------------------------
        # Compact [N] numbering, build citations array + _citations_payload
        # from the structured registry — no regex format detection.
        if isinstance(final_output, dict):
            final_output = _finalize_citations_from_registry(
                final_output,
                _citation_registry,
            )
            # Safety net: strip residual metadata the LLM leaked despite
            # pre-assigned [N] markers.  Remove once telemetry confirms
            # zero hits.
            from app.services.agent.validator import strip_leaked_metadata

            final_output = strip_leaked_metadata(final_output)

        # Attach citation registry for downstream integrity checks.
        if isinstance(final_output, dict):
            final_output['_citation_registry'] = _citation_registry

        # ---- Attach pending uploads for lifecycle post-eval processing --------
        if _pending_uploads and isinstance(final_output, dict):
            final_output['_pending_uploads'] = _pending_uploads

        # ---- Disabled-submission-tool fallback --------------------------------
        # If a tool with "submit" in its name was disabled (e.g. circuit-broken
        # or non-existent), the agent's intended output is in the tool_use input
        # args.  Capture it before the generic fallback.
        if not isinstance(final_output, dict) and _disabled_tools:
            for _msg in reversed(messages):
                if _msg.get('role') != 'assistant':
                    continue
                _content = _msg.get('content', [])
                if not isinstance(_content, list):
                    continue
                for _blk in reversed(_content):
                    _blk_dict = (
                        _blk
                        if isinstance(_blk, dict)
                        else (
                            _strip_parsed(_blk) if hasattr(_blk, 'model_dump') else {}
                        )
                    )
                    if _blk_dict.get('type') != 'tool_use':
                        continue
                    _blk_name = _blk_dict.get('name', '')
                    if _blk_name not in _disabled_tools:
                        continue
                    if 'submit' not in _blk_name.lower():
                        continue
                    _inp = _blk_dict.get('input', {})
                    if isinstance(_inp, dict) and _inp:
                        for _key in ('response', 'output', 'result', 'data'):
                            _candidate = _inp.get(_key)
                            if isinstance(_candidate, dict) and _candidate:
                                logger.info(
                                    'Output captured from disabled submission tool %s arg (%s)',
                                    _blk_name,
                                    _key,
                                )
                                final_output = _candidate
                                break
                        if isinstance(final_output, dict):
                            break
                        # Fall back: treat full input as output if it has substance
                        _min_submit_fields = 2
                        if len(_inp) > _min_submit_fields:
                            logger.info(
                                'Output captured from disabled submission tool %s full input',
                                _blk_name,
                            )
                            final_output = _inp
                            break
                if isinstance(final_output, dict):
                    break

        # ---- Output capture (multi-stage recovery) ---------------------------
        if not isinstance(final_output, dict):
            recovered = _recover_json_output(
                final_output,
                output_schema=skill.output_schema,
                call_budget=call_budget,
                tracer=tracer,
                scratch_pad=scratch_pad,
                messages=messages,
            )
            if recovered is not None:
                logger.info('Output recovered from non-dict final output')
                final_output = ensure_output_defaults(recovered)
            else:
                logger.warning(
                    'Output contract violated: agent did not produce a valid '
                    'JSON dict and all recovery attempts failed'
                )
                budget_exceeded = True

    except TaskCancelledException:
        logger.info('Task cancelled (agent token revoked) — aborting execution')
        raise
    except BudgetExhaustedError:
        logger.warning('LLM call budget exhausted during execution')
        budget_exceeded = True

    # Budget exceeded: return intermediary message with scratch pad state
    if budget_exceeded and final_output is None and scratch_pad is not None:
        final_output = {
            'output_text': 'Budget exceeded. Partial progress in scratch pad.',
            'output_docs': [],
            '_scratch_pad_state': scratch_pad.read_all(),
            '_partial': True,
        }

    return final_output, budget_exceeded, replan_requested
