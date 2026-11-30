"""Core executor — autonomous single-loop execution.

This module contains the public ``execute()`` function, extracted from the
monolithic ``executor.py``.  Helper functions are imported from sibling
submodules; the execution logic is otherwise identical to the original.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any

from app.schemas.types import (
    BudgetExhaustedError,
    CallBudget,
    Notes,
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
from app.services.agent.llm_utils import (
    _strip_parsed,
    get_client,
    system_with_cache,
)
from app.services.agent.observability import AgentTracer

from .checks import (
    _build_async_pairs,
    _check_replan_triggers,
    _check_soft_replan_triggers,
    _check_sufficiency,
)
from .citation_registry import CitationRegistry
from .constants import (
    _COST_AWARENESS_PROMPT,
    _ERROR_CIRCUIT_BREAKER_THRESHOLD,
    _INTERVAL_CAP_MARGIN,
    _LOW_RELEVANCE_CONSECUTIVE_THRESHOLD,
    _PINNED_SKILLS_MAX_CHARS,
    _READ_STAGNATION_MIN_UNPRODUCTIVE,
    _RECLASS_CHECK_INTERVAL,
    _RETRIEVAL_PIVOT_MIN_CALLS,
    _SYNTHESIS_GUARD_THRESHOLD,
    _TOTAL_RETRIEVAL_PIVOT_THRESHOLD,
)
from .context import (
    _build_eviction_stubs,
    _compress_old_tool_results,
    _format_resolved_context,
    _truncate_conversation_messages,
)
from .dispatch import build_tool_schemas
from .evidence import _prior_citation_annotations, _seed_context_document_citations
from .history import _save_step_conversation
from .streaming import _stream_llm_call
from .tool_handler import (
    ToolBlockResult,
    finalize_output,
    process_mcp_batch,
    process_response_blocks,
)
from .types import ExecutionContext, ExecutionState

logger = logging.getLogger(__name__)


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
    doc_citations_text: str = '',
) -> list[dict[str, Any]]:
    """Build the initial conversation messages for the executor."""
    plan = ctx.plan
    task = ctx.task
    skill = ctx.skill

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
            'When you have gathered all needed information, call '
            '`submit_output` to deliver your final answer.\n\n' + plan.plan_text
        )
    else:
        user_parts.append(
            '## Task Execution\n\n'
            'Analyze the task below and plan your approach. As your FIRST '
            'action, briefly outline your strategy (what tools to use, what '
            'information to gather, and how to produce the final output). '
            'Then execute that strategy.\n\n'
            'When you have gathered all needed information, call '
            '`submit_output` to deliver your final answer.'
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

    # Pre-registered document citation markers
    if doc_citations_text:
        user_parts.append(doc_citations_text)

    # Information needs from planner
    if plan.initial_information_needs:
        _needs_list = '\n'.join(f'- {n}' for n in plan.initial_information_needs)
        user_parts.append(
            '## Information Needs\n\n'
            'These information needs must be addressed before submitting output. '
            'Use the `information_needs` tool to track their status. The '
            '`submit_output` gate will reject your output if any need has '
            'status "not_attempted".\n\n' + _needs_list
        )

    # Evaluator feedback for retry with same plan
    if evaluator_feedback:
        user_parts.append(
            '## RETRY ATTEMPT — FOCUS ON EVALUATOR FEEDBACK\n\n'
            '**This is a retry attempt.** Review the evaluator feedback '
            'below and address the specific issues.\n\n'
            f'Evaluator feedback:\n{evaluator_feedback}'
        )
    elif prior_attempt_output is not None:
        user_parts.append(
            '## RETRY ATTEMPT\n\n'
            '**This is a retry attempt.** Do NOT repeat research that '
            'already produced results. If the plan includes retrieval '
            'phases for data you have not yet found, execute those '
            'phases.\n\n'
            'When you have all needed data, call `submit_output` to deliver '
            'your final answer.'
        )

    # Output schema requirement
    if skill.output_schema:
        user_parts.append(
            '## Output requirement\n\n'
            'When you have gathered all needed information, call the '
            '`submit_output` tool to deliver your final answer. This is the '
            'ONLY way to produce output — do NOT write raw JSON as a text '
            'message. The tool will validate your submission against the '
            'output contract.\n\n'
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

    # Seed information needs from planner
    if plan.initial_information_needs:
        for desc in plan.initial_information_needs:
            state.information_needs.add(desc, declared_by='planner', round_num=0)
        logger.info(
            'Seeded %d information need(s) from plan',
            len(plan.initial_information_needs),
        )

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
    citation_registry: CitationRegistry | None = None,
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

    # Initialize notes.md workspace (free-form prose, always re-injected)
    state.notes = Notes(workspace_dir) if workspace_dir else None

    # Reuse citation registry from a prior attempt so that [N] markers
    # recorded in the scratch pad still resolve to their original sources.
    if citation_registry is not None:
        state.evidence.citation_registry = citation_registry

    # Local aliases for the loop (keeps the existing code unchanged)
    budget_exceeded = False
    replan_requested = False
    step_number = 1

    max_tool_rounds = ctx.max_tool_rounds
    execution_timeout = ctx.execution_timeout
    context_budget = ctx.context_budget
    execute_max_tokens = ctx.execute_max_tokens
    reasoning_summary_limit = 8_000

    checkpoint_interval = ctx.checkpoint_interval
    error_cb_threshold = _ERROR_CIRCUIT_BREAKER_THRESHOLD

    tool_schemas = ctx.tool_schemas
    _static_system_blocks = ctx.static_system_blocks
    exec_model = ctx.exec_model
    deadline = ctx.deadline

    python_opened_paths = state.cache.python_opened_paths

    # Pre-register document IDs from input context into the citation registry.
    # Also include documents known from the download manifest so that retry
    # attempts (which may skip MCP calls) still have citation markers.
    _doc_ids = list(task.input_context.get('document_ids', []))
    _doc_names: dict[str, str] = {}
    if download_manifest is not None:
        _seen = set(_doc_ids)
        for _entry in download_manifest.entries.values():
            if _entry.document_id:
                _doc_names[_entry.document_id] = _entry.filename
                if _entry.document_id not in _seen:
                    _doc_ids.append(_entry.document_id)
                    _seen.add(_entry.document_id)
    _doc_citations_text = _seed_context_document_citations(
        _doc_ids, state.evidence.citation_registry, doc_names=_doc_names
    )

    # When retrying with a carried-over citation registry, annotate entries
    # from the prior attempt (chunks, URLs) so the LLM knows what [N]
    # markers in the scratch pad refer to.
    if citation_registry is not None:
        _prior_ann = _prior_citation_annotations(
            state.evidence.citation_registry,
            seeded_source_ids=set(_doc_ids),
        )
        if _prior_ann:
            _doc_citations_text += _prior_ann

    messages = _build_initial_messages(
        ctx,
        prior_attempt_output,
        evaluator_feedback,
        python_opened_paths,
        doc_citations_text=_doc_citations_text,
    )

    final_output: Any = None
    _output_accepted = False  # set when submit_output succeeds
    _pinned_skills = state.pinned_skills
    _cheap_calls_used = state.calls.cheap_calls_used
    _expensive_calls_used = state.calls.expensive_calls_used
    _sufficiency_bounces = state.output.sufficiency_bounces

    _disabled_this_round = state.circuit_breaker.disabled_this_round

    _consecutive_unproductive = state.circuit_breaker.consecutive_unproductive
    progress_tracker = state.progress_tracker

    _replan_fire_counts = state.replan_fire_counts
    _last_nudge_rounds = state.last_nudge_rounds
    _last_checkpointed_count = state.last_checkpointed_count

    # Stagnation circuit breaker: track recent tool-name sets to detect
    # loops where the agent repeats the same tools without progress.
    _stagnation_window = 4  # consecutive rounds with same tool set
    _recent_tool_sets: list[frozenset[str]] = []

    from app.services.agent.tools.http_utils import CircuitBreaker as _CircuitBreaker

    _web_search_breaker = _CircuitBreaker(threshold=3)

    try:
        for round_num in range(max_tool_rounds):
            if time.monotonic() > deadline:
                logger.warning(
                    'Execution exceeded wall-clock timeout (%.0fs) — returning partial result',
                    execution_timeout,
                )
                break

            # Dynamic budget cap enforcement (range() is evaluated once, so
            # reassigning max_tool_rounds mid-loop needs an explicit guard).
            if state.calls.budget_capped and round_num >= max_tool_rounds:
                logger.info(
                    'Dynamic budget cap reached at round %d (cap=%d)',
                    round_num + 1,
                    max_tool_rounds,
                )
                break

            # Reset per-round state
            _disabled_this_round.clear()

            # ---- Structured execution trace logging -----
            if tracer is not None:
                _needs_status: dict[str, int] = {}
                if state.information_needs.list_all():
                    _all_needs = state.information_needs.list_all()
                    _needs_status = {
                        'total': len(_all_needs),
                        'resolved': sum(
                            1 for n in _all_needs if n.status == 'resolved'
                        ),
                        'not_attempted': len(
                            state.information_needs.get_not_attempted()
                        ),
                    }
                tracer.event(
                    name='execution_step',
                    metadata={
                        'round': round_num + 1,
                        'max_rounds': max_tool_rounds,
                        'budget_remaining': (
                            call_budget.remaining if call_budget else None
                        ),
                        'facts_recorded': state.facts.count(),
                        'information_needs': _needs_status,
                        'has_output': state.output.final_output is not None,
                        'retrieval_calls': state.calls.total_retrieval_calls,
                    },
                    parent=parent_span,
                )

            # ---- Progressive tool result eviction ---------------------------
            _compress_old_tool_results(messages, round_num, keep_recent=5)

            # ---- Context window management ----------------------------------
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
                    except OSError:
                        logger.warning(
                            'Failed to save conversation before truncation',
                            exc_info=True,
                        )
                # Target: keep messages at ~40% of budget after trim
                target_budget = int(context_budget * 0.4)
                messages, _, dropped_rounds = _truncate_conversation_messages(
                    messages, target_budget
                )

                # Mark context as degraded — gates destructive scratch pad writes
                state.context_truncated = True

                # Build eviction stubs from dropped rounds
                eviction_stubs = _build_eviction_stubs(dropped_rounds)

                # Inject truncation notice after the first user message
                has_truncation_notice = any(
                    isinstance(m.get('content'), str)
                    and 'Earlier conversation was truncated' in m['content']
                    for m in messages[1:3]
                )
                if len(messages) > 1 and not has_truncation_notice:
                    notice_parts = [
                        'NOTE: Earlier conversation was truncated to fit '
                        'the context window. Your notes.md and facts table '
                        'are always re-injected each round — they survive '
                        'truncation. Evicted tool results can be re-fetched '
                        'if needed (see stubs below).',
                    ]
                    if eviction_stubs:
                        notice_parts.append(
                            'The following tool calls were evicted:\n' + eviction_stubs
                        )
                    notice_parts.append(
                        'NEXT ACTION: Check your facts table and notes above. '
                        'If you have the data you need, call submit_output. '
                        'Otherwise continue searching with new queries — '
                        'do NOT repeat searches that already ran.'
                    )
                    messages.insert(
                        1,
                        {
                            'role': 'user',
                            'content': '\n\n'.join(notice_parts),
                        },
                    )

            # ---- Build system blocks -----------------------------------------
            # Block 1 (static): base instructions + catalog summary (cached).
            # Block 2 (variable): pinned skills — lives in the system prompt
            # so it does NOT consume context_budget and is immune to
            # conversation truncation.  Gets its own cache breakpoint so
            # rounds where skills don't change still hit the cache.
            system_blocks: list[dict[str, Any]] = list(_static_system_blocks)

            if _pinned_skills:
                _skills_parts: list[str] = []
                _skills_total = 0
                for _sk in _pinned_skills:
                    if _skills_total + len(_sk) > _PINNED_SKILLS_MAX_CHARS:
                        break
                    _skills_parts.append(_sk)
                    _skills_total += len(_sk)
                if _skills_parts:
                    system_blocks.append(
                        {
                            'type': 'text',
                            'text': (
                                '# Discovered Skills (pinned mid-execution)\n\n'
                                + '\n\n---\n\n'.join(_skills_parts)
                            ),
                            'cache_control': {'type': 'ephemeral'},
                        }
                    )

            dynamic_parts: list[str] = []
            if call_budget is not None and call_budget.at_warning_threshold:
                _cheap_remaining = plan.budget.cheap_call_budget - _cheap_calls_used
                _expensive_remaining = (
                    plan.budget.expensive_call_budget - _expensive_calls_used
                )
                dynamic_parts.append(
                    f'BUDGET WARNING: You have {call_budget.remaining} LLM calls '
                    f'remaining (cheap tools: {_cheap_remaining}, expensive tools: '
                    f'{_expensive_remaining}). Call submit_output NOW with '
                    'available information rather than performing additional '
                    'searches. Set requires_human_review: true for any gaps.'
                )
            # MCP budget exhaustion — redundant signal that survives context
            # truncation.  The per-tool_result error may be evicted but this
            # dynamic-context injection is rebuilt every round.
            _mcp_used = state.calls.mcp_calls
            if ctx.max_mcp_calls > 0 and _mcp_used >= ctx.max_mcp_calls:
                _facts_count = state.facts.count()
                dynamic_parts.append(
                    f'MCP BUDGET EXHAUSTED: You have used all '
                    f'{ctx.max_mcp_calls} MCP calls — no more MCP '
                    f'tools can be called. You have {_facts_count} recorded '
                    f'facts. Call submit_output NOW with available data. '
                    f'Do NOT attempt any mcp_* tool calls — they will be blocked.'
                )

            # Notes and facts — always re-injected so they survive eviction.
            _notes_text = state.notes.read_cap(max_chars=2000) if state.notes else ''
            _facts_table = state.facts.to_table()
            if _notes_text or _facts_table:
                _memory_block = ''
                if _notes_text:
                    _memory_block += f'## Notes\n\n{_notes_text}\n\n'
                if _facts_table:
                    _memory_block += f'## Facts\n\n{_facts_table}'
                dynamic_parts.append(_memory_block.strip())

            if dynamic_parts:
                _dynamic_msg = '\n\n'.join(dynamic_parts)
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
                    round_num=round_num,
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
            if response.stop_reason == 'max_tokens':
                logger.warning(
                    'LLM response truncated (stop_reason=max_tokens) at round %d',
                    round_num + 1,
                )
                _has_broken_tool_calls = any(
                    block.type == 'tool_use' and not block.input
                    for block in response.content
                )
                if _has_broken_tool_calls:
                    messages.append(
                        {
                            'role': 'assistant',
                            'content': [_strip_parsed(b) for b in response.content],
                        }
                    )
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
            block_result: ToolBlockResult = process_response_blocks(
                response.content,
                ctx=ctx,
                state=state,
                round_num=round_num,
                step_number=step_number,
                web_search_breaker=_web_search_breaker,
                error_cb_threshold=error_cb_threshold,
                reasoning_summary_limit=reasoning_summary_limit,
            )

            tool_results = block_result.tool_results
            tool_calls_summary = block_result.tool_calls_summary
            has_tool_use = block_result.has_tool_use
            _pending_mcp = block_result.pending_mcp
            if block_result.final_output is not None:
                final_output = block_result.final_output
            if block_result.output_accepted:
                _output_accepted = True

            # --- Flush deferred MCP batch (parallel dispatch) ---
            if _pending_mcp:
                has_tool_use = True
                mcp_results, mcp_summary = process_mcp_batch(
                    _pending_mcp,
                    ctx=ctx,
                    state=state,
                    round_num=round_num,
                    web_search_breaker=_web_search_breaker,
                    error_cb_threshold=error_cb_threshold,
                    reasoning_summary_limit=reasoning_summary_limit,
                )
                tool_results.extend(mcp_results)
                tool_calls_summary.extend(mcp_summary)
                _pending_mcp.clear()

            # Broadcast tool_result events so the UI sees progressive output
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
                        logger.debug(
                            'Failed to push tool_result event',
                            exc_info=True,
                        )

            # ---- Early exit after accepted submit_output ----
            if _output_accepted:
                logger.info(
                    'submit_output accepted — terminating execution loop at round %d',
                    round_num + 1,
                )
                break

            if not has_tool_use:
                # Sufficiency gate: reject premature exit if output is incomplete
                _insufficiency = _check_sufficiency(
                    state.facts,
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

            # Priority 1: Fruitless retrieval pivot — the agent keeps
            # reformulating queries (bypassing exact-match dedup) but
            # retrieval consistently returns low-relevance results.
            # Fires on either:
            #   a) N consecutive low-relevance retrievals, OR
            #   b) M total retrieval calls with no meaningful extracted values
            #   c) 2+ retrieval calls with extracted_values still containing
            #      only question-document data (no answer-document data)
            _sp_ev = state.facts.count()
            _has_task_id = bool(task.input_context.get('task_id'))
            # Check for "question document only" pattern: agent retrieved
            # something but has not yet recorded facts or resolved needs.
            _open_needs = state.information_needs.get_not_attempted()
            _early_pivot_needed = (
                state.calls.total_retrieval_calls >= _RETRIEVAL_PIVOT_MIN_CALLS
                and _sp_ev > 0
                and not state.calls.has_checked_task_data
                and not _last_nudge_rounds.get('_retrieval_fallback_fired')
                and len(_open_needs) >= 1
            )

            if nudge_msg is None and _early_pivot_needed:
                _total_r = state.calls.total_retrieval_calls
                _last_nudge_rounds['_retrieval_fallback_fired'] = True
                nudge_msg = (
                    f'RETRIEVAL PIVOT: You have made {_total_r} retrieval '
                    f'calls but still have unresolved information needs. '
                    f'Your retrieval likely returned the question document '
                    f'(e.g. the notice) — not the supporting documents '
                    f'(workpapers, filed returns, schedules).\n\n'
                    f'FALLBACK LADDER — try these in order:\n'
                    f'1. Search by SPECIFIC DOLLAR AMOUNT (e.g. "$290,929,708" '
                    f'or "290929708") — amounts are unique identifiers\n'
                    f'2. Search for the FORM TYPE (e.g. "CT-1120 Schedule D" '
                    f'or "Form 1120 Other Deductions")\n'
                    f'3. Search for WORKPAPER or SUPPORTING SCHEDULE by name\n'
                    f'4. Check task comments (mcp_get_pm_entity with entity_type="task_comments") for '
                    f'references to specific documents\n'
                    f'5. Download and inspect linked files directly\n\n'
                    f'Use ONE focused query per retrieval call. Do NOT '
                    f'repeat keyword dumps.'
                )
                logger.info(
                    'Early retrieval pivot (fallback ladder) at round %d: '
                    'total_retrievals=%d, facts_count=%d, open_needs=%d',
                    round_num + 1,
                    _total_r,
                    _sp_ev,
                    len(_open_needs),
                )

            if nudge_msg is None and (
                state.calls.consecutive_low_relevance
                >= _LOW_RELEVANCE_CONSECUTIVE_THRESHOLD
                or (
                    state.calls.total_retrieval_calls
                    >= _TOTAL_RETRIEVAL_PIVOT_THRESHOLD
                    and _sp_ev == 0
                )
            ):
                _total_r = state.calls.total_retrieval_calls
                _consec = state.calls.consecutive_low_relevance
                _task_hint = ''
                if _has_task_id and not state.calls.has_checked_task_data:
                    _task_hint = (
                        '- Call mcp_get_pm_entity with entity_type="task" '
                        'and entity_type="task_comments" for the task_id '
                        'in your input context — task comments often '
                        'contain the direct answer.\n'
                    )
                nudge_msg = (
                    f'FRUITLESS RETRIEVAL: You have made {_total_r} '
                    f'retrieval calls ({_consec} consecutive with low '
                    f'relevance scores). Retrieval is NOT yielding '
                    f'useful results for this question.\n\n'
                    f'STOP using retrieve_internal/retrieve_external. '
                    f'Pivot to alternative data sources:\n'
                    + _task_hint
                    + '- Download and inspect linked files directly '
                    '(check task data for document IDs).\n'
                    '- If you have a document_id, call '
                    'mcp_get_document or download_file.\n'
                    '- Use your notes and facts table to produce the '
                    'best answer you can with available data.'
                )
                # Reset consecutive counter so the nudge doesn't
                # fire every single round after this.
                state.calls.consecutive_low_relevance = 0
                logger.info(
                    'Fruitless retrieval pivot at round %d: '
                    'total=%d, consecutive_low=%d, extracted=%d',
                    round_num + 1,
                    _total_r,
                    _consec,
                    _sp_ev,
                )

            # Priority 3: Final-round synthesis guard — fires once when the
            # agent is deep into its budget without having produced output.
            if (
                nudge_msg is None
                and final_output is None
                and not _last_nudge_rounds.get('_synthesis_guard_fired')
                and max_tool_rounds > 0
                and (round_num + 1) / max_tool_rounds >= _SYNTHESIS_GUARD_THRESHOLD
            ):
                _remaining = max_tool_rounds - round_num - 1
                nudge_msg = (
                    f'SYNTHESIS REQUIRED: You have used {round_num + 1} of '
                    f'{max_tool_rounds} rounds ({_remaining} remaining) and '
                    f'have NOT called submit_output yet. You MUST produce '
                    f'your final output NOW using the data in your notes '
                    f'and facts table. Do NOT perform additional retrievals. '
                    f'Call submit_output on your next turn. If some data is '
                    f'missing, mark those sections as [DRAFT — REQUIRES '
                    f'REVIEW] and submit anyway — a partial output is '
                    f'always better than no output.'
                )
                _last_nudge_rounds['_synthesis_guard_fired'] = True
                logger.info(
                    'Synthesis guard fired at round %d/%d',
                    round_num + 1,
                    max_tool_rounds,
                )

            # Priority 4: Soft replan triggers from information needs.
            if nudge_msg is None and not _last_nudge_rounds.get('_soft_replan_fired'):
                _soft_replan_msg = _check_soft_replan_triggers(
                    state.information_needs,
                    round_num,
                    max_tool_rounds,
                    plan,
                )
                if _soft_replan_msg:
                    nudge_msg = _soft_replan_msg
                    _last_nudge_rounds['_soft_replan_fired'] = True
                    logger.info(
                        'Soft replan trigger at round %d: %s',
                        round_num + 1,
                        _soft_replan_msg[:100],
                    )

            if nudge_msg:
                logger.info(
                    'Injecting nudge at round %d: %s',
                    round_num + 1,
                    nudge_msg[:100],
                )
                messages.append({'role': 'user', 'content': nudge_msg})

            # ---- Interval-based budget cap (no LLM cost) ----
            # If facts are recorded and all information needs are resolved,
            # cap the budget to avoid unnecessary extra rounds.
            if (
                final_output is None
                and not state.calls.budget_capped
                and round_num > 0
                and (round_num + 1) % _RECLASS_CHECK_INTERVAL == 0
                and state.facts.count() > 0
            ):
                _has_open = bool(state.information_needs.get_not_attempted())
                if not _has_open:
                    max_tool_rounds = min(
                        max_tool_rounds,
                        round_num + 1 + _INTERVAL_CAP_MARGIN,
                    )
                    state.calls.budget_capped = True
                    logger.info(
                        'Interval reclassification at round %d — capping to '
                        '%d rounds (facts=%d, no open needs)',
                        round_num + 1,
                        max_tool_rounds,
                        state.facts.count(),
                    )

            # ---- Progress tracking (feeds the progress nudge detector) -----
            _made_progress = (
                progress_tracker.has_progress_since(round_num - 1)
                or final_output is not None
            )
            if _made_progress:
                _consecutive_unproductive = 0
            else:
                _consecutive_unproductive += 1

            # ---- Read-only stagnation detection ----
            # Catches loops where the agent reads scratch pad repeatedly
            # without writing anything or using search_conversation_history.
            if (
                progress_tracker.is_read_stagnating(threshold=5)
                and final_output is None
                and not state.calls.budget_capped
                and _consecutive_unproductive >= _READ_STAGNATION_MIN_UNPRODUCTIVE
            ):
                _read_count = progress_tracker._reads_since_last_write
                messages.append(
                    {
                        'role': 'user',
                        'content': (
                            'READ-ONLY STAGNATION: You have read your notes '
                            f'{_read_count} times without '
                            'writing any new data. Reading the same values repeatedly '
                            'will not produce new information.\n\n'
                            'MANDATORY: Either (a) perform a new search with a '
                            'different strategy, or (b) call submit_output NOW '
                            'with your current data. Avoid re-reading notes '
                            'or facts without taking new action first.'
                        ),
                    }
                )
                # Reset to avoid spamming — give agent one chance to recover
                progress_tracker._reads_since_last_write = 0

            # ---- Stagnation circuit breaker ----
            # Track the set of tool names used this round.  If the same
            # set repeats for _stagnation_window consecutive rounds and
            # no new extracted values are produced, force a budget cap so
            # the synthesis guard fires and the agent submits output.
            _round_tool_names = frozenset(
                tc['tool'] for tc in tool_calls_summary if 'tool' in tc
            )
            _recent_tool_sets.append(_round_tool_names)
            if len(_recent_tool_sets) > _stagnation_window:
                _recent_tool_sets.pop(0)

            if (
                len(_recent_tool_sets) == _stagnation_window
                and final_output is None
                and not state.calls.budget_capped
                and len(set(_recent_tool_sets)) == 1  # all identical
                and _consecutive_unproductive >= _stagnation_window
            ):
                # Force-cap budget to end the loop
                max_tool_rounds = min(max_tool_rounds, round_num + 3)
                state.calls.budget_capped = True
                logger.warning(
                    'Stagnation circuit breaker at round %d — '
                    'same tools %s repeated %d times with no progress. '
                    'Capping budget to %d.',
                    round_num + 1,
                    _round_tool_names,
                    _stagnation_window,
                    max_tool_rounds,
                )
                messages.append(
                    {
                        'role': 'user',
                        'content': (
                            f'STAGNATION DETECTED: You have called the same tools '
                            f'({", ".join(sorted(_round_tool_names))}) for '
                            f'{_stagnation_window} consecutive rounds without '
                            f'producing new data. You are in a loop. '
                            f'STOP repeating these calls. You have 2 rounds '
                            f'remaining. Use your notes and facts table to '
                            f'call submit_output NOW. A partial answer is '
                            f'better than no answer.'
                        ),
                    }
                )

            # ---- Replan trigger checking ---
            if plan.replan_triggers:
                fired_id = _check_replan_triggers(
                    plan.replan_triggers,
                    round_num,
                    scratch_pad,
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
                except OSError:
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
            except OSError:
                logger.warning('Failed to save final conversation', exc_info=True)

        # ---- Capture self-generated plan for auditability -------------------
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

        # ---- Output finalization (critique, citation, recovery) -------------
        last_tool_output = state.output.last_tool_output
        final_output, _fin_budget_exceeded = finalize_output(
            final_output,
            last_tool_output,
            ctx=ctx,
            state=state,
            messages=messages,
        )
        if _fin_budget_exceeded:
            budget_exceeded = True

    except TaskCancelledException:
        logger.info('Task cancelled (agent token revoked) — aborting execution')
        raise
    except BudgetExhaustedError:
        logger.warning('LLM call budget exhausted during execution')
        budget_exceeded = True

    # Budget exceeded: return intermediary message with available state
    if budget_exceeded and final_output is None:
        _notes_snapshot = state.notes.read() if state.notes else ''
        _facts_snapshot = state.facts.to_table()
        final_output = {
            'output_text': 'Budget exceeded. Partial progress in notes/facts.',
            'output_docs': [],
            '_notes_snapshot': _notes_snapshot,
            '_facts_snapshot': _facts_snapshot,
            '_partial': True,
        }

    return final_output, budget_exceeded, replan_requested
