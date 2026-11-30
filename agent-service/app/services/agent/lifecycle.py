"""Agent lifecycle — plan → execute → evaluate → retry/finish.

New architecture: the planner subsumes classification, budgeting, skill
selection, and evaluation criteria generation.  The evaluator is hybrid
(programmatic hard metrics first, then LLM soft metrics).  Failure mode
classification drives retry routing.
"""

from __future__ import annotations

import contextlib
import logging
import shutil as _shutil
import tempfile as _tempfile
from pathlib import Path as _Path
from typing import Any, Literal

from app.core.constants import TaskStatus, ToolName
from app.schemas.types import (
    AgentOutput,
    BudgetExhaustedError,
    CallBudget,
    EvaluationResult,
    FailureMode,
    GapEntry,
    PartialResult,
    PlanEvalCriteria,
    PlanOutput,
    PriorRunContext,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
    TaskResult,
)
from app.services.agent import executor, planner, skills, validator
from app.services.agent.core_api_client import (
    TaskCancelledException,
    get_core_api_client,
)
from app.services.agent.hard_evaluator import evaluate_hard_metrics
from app.services.agent.observability import get_tracer
from app.services.agent.output_refiner import critique_and_revise, critique_only
from app.services.agent.skill_config import clamp_budget
from app.services.agent.soft_evaluator import evaluate_soft_metrics
from app.services.agent.tools import download, mcp_client

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Lifecycle constants
# ---------------------------------------------------------------------------

_MAX_RETRIES: int = 2

# Partial result confidence thresholds
_CONFIDENCE_MEDIUM_THRESHOLD = 0.7
_CONFIDENCE_LOW_THRESHOLD = 0.4
_USABLE_THRESHOLD = 0.3
_CRITIQUE_REEXEC_MIN_BUDGET = 15

# All non-internal tools every agent gets access to.
_ALL_AGENT_TOOLS: list[str] = [
    ToolName.FILE_EXCEL,
    ToolName.FILE_WORD,
    ToolName.FILE_PDF,
    ToolName.BASH,
    ToolName.PYTHON,
    ToolName.DOWNLOAD,
    ToolName.MCP_CLIENT,
    ToolName.SPAWN_SUB_AGENT,
    ToolName.HTTP_CALL,
    ToolName.EXCEL_INSPECT,
    ToolName.EXCEL_READ_RANGE,
    ToolName.WEB_SEARCH,
    ToolName.WEB_FETCH,
    ToolName.SITE_TRAVERSE,
    ToolName.UPLOAD_DOCUMENT,
]

_AGENT_OUTPUT_SCHEMA: dict[str, Any] = AgentOutput.model_json_schema()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _cleanup_task_workspace(task_workspace: str, task_id: str) -> None:
    """Remove the task workspace directory.

    Called in a ``finally`` block so cleanup runs even on errors or
    cancellation.  Best-effort — failures are logged but never raised.
    """
    workspace_path = _Path(task_workspace)
    if workspace_path.exists():
        try:
            _shutil.rmtree(workspace_path, ignore_errors=True)
            logger.debug('Task %s | removed workspace %s', task_id, task_workspace)
        except Exception:
            logger.debug('Task %s | workspace removal failed', task_id, exc_info=True)


def _build_instructions(task: TaskRequest) -> str:
    """Build agent instructions: base prompt + skill catalog summary."""
    if task.instructions_override:
        return task.instructions_override
    return skills.discover_and_load()


def _build_skill(task: TaskRequest) -> SkillConfig:
    """Build a SkillConfig for the task.

    All budgets come from the planner — the skill config only carries
    instructions, allowed tools, and the output schema.
    """
    return SkillConfig(
        allowed_tools=list(_ALL_AGENT_TOOLS),
        instructions=_build_instructions(task),
        output_schema=_AGENT_OUTPUT_SCHEMA,
    )


def _serialize_final_output(final_output: Any) -> str:
    """Coerce the agent's final output into a string for core-api submission.

    When the output is a dict with an ``output_text`` key (the standard
    AgentOutput schema), we return *only* that human-readable text.
    ``output_docs`` is not included in the response payload — document
    linkage is handled server-side by the agent-upload endpoint.
    Citations are transmitted separately via
    ``ChatService.persistCitations``, so nothing is lost.
    """
    import json as _json

    if final_output is None:
        return ''
    if isinstance(final_output, dict):
        text = final_output.get('output_text')
        if isinstance(text, str) and text.strip():
            return text
        return _json.dumps(final_output, default=str)
    if isinstance(final_output, str):
        return final_output
    try:
        return _json.dumps(final_output, default=str)
    except Exception:
        return str(final_output)


def _build_stream_event_payload(
    task: TaskRequest,
    result: TaskResult,
    output_str: str,
) -> tuple[str, dict[str, Any]]:
    """Build the stream event name and payload for core-api."""
    is_success = result.status == TaskStatus.COMPLETED
    is_partial = result.status == TaskStatus.PARTIAL
    event = 'done' if (is_success or is_partial) else 'error'

    payload: dict[str, Any] = {
        'agentTaskId': task.agent_task_id,
        'status': result.status,
    }
    if is_success or is_partial:
        payload['output'] = output_str
        if is_partial and result.partial_result:
            payload['partial'] = True
            payload['gaps'] = [g.model_dump() for g in result.partial_result.gaps]
            payload['confidence'] = result.partial_result.overall_confidence
    else:
        _err_msg = result.error or 'Task failed'
        payload['error'] = _err_msg
        # Frontend checks 'message' then 'reason' for display text.
        payload['message'] = _err_msg
        payload['reason'] = _err_msg

    return event, payload


def _submit_or_fail(
    core_api: Any,
    task: TaskRequest,
    result: TaskResult,
    output_str: str,
    citations_payload: Any | None,
) -> None:
    """Submit final response to core-api, or mark as FAILED."""
    is_success = result.status == TaskStatus.COMPLETED
    is_partial = result.status == TaskStatus.PARTIAL

    try:
        if (is_success or is_partial) and output_str:
            logger.info(
                'Submitting response to core-api | task=%s output_len=%d citations=%s',
                task.agent_task_id,
                len(output_str),
                bool(citations_payload),
            )
            ok = core_api.submit_response(
                task.agent_task_id,
                task.auth_token,
                output=output_str,
                citations=citations_payload,
            )
            logger.info(
                'submit_response result | task=%s success=%s',
                task.agent_task_id,
                ok,
            )
        else:
            logger.warning(
                'Skipping submit_response — falling back to FAILED | '
                'task=%s is_success=%s is_partial=%s output_str_truthy=%s',
                task.agent_task_id,
                is_success,
                is_partial,
                bool(output_str),
            )
            core_api.update_status(
                task.agent_task_id,
                task.auth_token,
                'FAILED',
                reason=result.error or 'Task failed',
            )
    except Exception:
        logger.warning('Failed to submit final response to core-api', exc_info=True)


def _push_result_to_core_api(
    task: TaskRequest,
    result: TaskResult,
) -> None:
    """Forward a finished TaskResult to core-api (best-effort)."""
    if not task.agent_task_id or not task.auth_token:
        return

    core_api = get_core_api_client()
    if not core_api.is_configured:
        return

    # Extract enriched citations before serializing the output so the
    # payload key doesn't leak into the output string.
    citations_payload = None
    if isinstance(result.output, dict):
        citations_payload = result.output.pop('_citations_payload', None)
        result.output.pop('_pending_uploads', None)
        result.output.pop('_citation_registry', None)

    output_str = _serialize_final_output(result.output)

    if task.streaming:
        try:
            event, payload = _build_stream_event_payload(task, result, output_str)
            core_api.push_stream_event(
                task.agent_task_id, task.auth_token, event, payload
            )
        except Exception:
            logger.debug('Failed to push terminal stream event', exc_info=True)

    _submit_or_fail(core_api, task, result, output_str, citations_payload)


def _build_trace_metadata(
    plan_output: PlanOutput | None = None,
    evaluation: EvaluationResult | None = None,
) -> dict:
    meta: dict = {}
    if plan_output is not None:
        with contextlib.suppress(Exception):
            meta['plan_output'] = plan_output.model_dump(mode='json')
    if evaluation is not None:
        with contextlib.suppress(Exception):
            meta['final_evaluation'] = evaluation.model_dump(mode='json')
    return meta


def _map_failure_to_gap_reason(
    mode: str,
) -> Literal['data_not_found', 'tool_unavailable', 'ambiguous_input', 'low_confidence']:
    """Map a failure mode to the corresponding gap reason."""
    gap_reason = Literal[
        'data_not_found', 'tool_unavailable', 'ambiguous_input', 'low_confidence'
    ]
    reason_map: dict[str, gap_reason] = {
        'insufficient_tools': 'tool_unavailable',
        'ambiguous_input': 'ambiguous_input',
        'bad_plan': 'data_not_found',
        'bad_execution': 'data_not_found',
    }
    return reason_map.get(mode, 'data_not_found')


def _extract_gaps(
    scratch_pad: StructuredScratchPad,
    plan_output: PlanOutput,
    failure_mode: FailureMode,
    output_dict: dict[str, Any],
) -> list[GapEntry]:
    """Extract structured gaps from scratch pad, eval criteria, and failures."""
    gap_reason = _map_failure_to_gap_reason(failure_mode.mode)
    gaps: list[GapEntry] = []

    # From scratch pad open_questions
    open_qs = scratch_pad.read_section('open_questions')
    if open_qs:
        for raw_line in open_qs.strip().split('\n'):
            stripped_line = raw_line.strip().lstrip('- ')
            if stripped_line:
                gaps.append(
                    GapEntry(
                        field_path='unknown',
                        description=stripped_line,
                        reason=gap_reason,
                    )
                )

    # From missing required fields (form_completeness hard metrics)
    for hm in plan_output.eval_criteria.hard_metrics:
        if hm.metric_type == 'form_completeness':
            for field in hm.check_params.get('required_fields', []):
                val = output_dict.get(field)
                if val is None or val in ('', []):
                    gaps.append(
                        GapEntry(
                            field_path=field,
                            description=f'Required field {field!r} is missing or empty',
                            reason=gap_reason,
                        )
                    )

    # From specific failures
    for sf in failure_mode.specific_failures:
        gaps.append(GapEntry(field_path='unknown', description=sf, reason=gap_reason))

    return gaps


def _compute_completeness(
    scratch_pad: StructuredScratchPad,
    plan_output: PlanOutput,
) -> float:
    """Compute completeness ratio from extracted values vs expected fields."""
    ev_count = scratch_pad.extracted_values_count()
    expected = max(
        1,
        sum(
            len(hm.check_params.get('required_fields', []))
            for hm in plan_output.eval_criteria.hard_metrics
            if hm.metric_type == 'form_completeness'
        )
        or 5,  # default expected count
    )
    return min(1.0, ev_count / expected)


def _completeness_to_confidence(
    completeness: float,
) -> Literal['high', 'medium', 'low', 'very_low']:
    """Map a completeness ratio to a confidence level."""
    if completeness > _CONFIDENCE_MEDIUM_THRESHOLD:
        return 'medium'
    if completeness > _CONFIDENCE_LOW_THRESHOLD:
        return 'low'
    return 'very_low'


def _build_partial_result(
    task: TaskRequest,
    final_output: Any,
    plan_output: PlanOutput,
    scratch_pad: StructuredScratchPad,
    failure_mode: FailureMode,
) -> TaskResult:
    """Build a TaskResult with structured partial results instead of a flat FAILED."""
    output_dict = (
        final_output
        if isinstance(final_output, dict)
        else {'output_text': str(final_output) if final_output else ''}
    )

    gaps = _extract_gaps(scratch_pad, plan_output, failure_mode, output_dict)
    completeness = _compute_completeness(scratch_pad, plan_output)
    confidence = _completeness_to_confidence(completeness)
    usable = completeness > _USABLE_THRESHOLD

    partial = PartialResult(
        output=output_dict,
        gaps=gaps,
        overall_confidence=confidence,
        completeness_ratio=round(completeness, 2),
        usable=usable,
    )

    status = TaskStatus.PARTIAL if usable else TaskStatus.FAILED
    error_msg = (
        f'{failure_mode.mode}: {failure_mode.reasoning}'
        if status == TaskStatus.FAILED
        else None
    )

    return TaskResult(
        task_id=task.task_id,
        status=status,
        output=final_output,
        error=error_msg,
        plan=plan_output,
        partial_result=partial,
    )


def _evaluate(
    task: TaskRequest,
    output: Any,
    plan_output: PlanOutput,
    scratch_pad: StructuredScratchPad,
    tracer: Any,
    call_budget: CallBudget | None,
    _parent_span: Any = None,
    retries_remaining: int = 0,
    citation_context: str = '',
) -> EvaluationResult:
    """Run hybrid evaluation: hard metrics first, then soft metrics.

    When hard metrics fail and retries remain, soft eval still runs for
    failure-mode classification (bad_plan vs bad_execution) so the retry
    router can make an informed decision.
    """
    # Hard fail on empty output
    if output is None or output in ('', {}, []):
        return EvaluationResult(
            passed=False,
            score=0,
            feedback='No output was produced by the executor.',
            failure_mode=FailureMode(
                mode='bad_execution',
                reasoning='Agent produced no output.',
                specific_failures=['no_output'],
            ),
            issues=['No output captured from execution.'],
        )

    output_dict = output if isinstance(output, dict) else {'output_text': str(output)}
    eval_criteria = plan_output.eval_criteria

    # Phase 1: Hard metrics (no LLM)
    hard_results = evaluate_hard_metrics(output_dict, eval_criteria.hard_metrics)
    hard_failures = [r for r in hard_results if not r.passed]

    if hard_failures:
        hard_feedback = 'Hard metric checks failed: ' + '; '.join(
            f'{r.metric_id}: {r.detail}' for r in hard_failures
        )
        hard_issues = [f'[{r.metric_id}] {r.detail}' for r in hard_failures]

        # Default failure mode — overridden by soft eval if available
        failure_mode = FailureMode(
            mode='bad_execution',
            reasoning='Programmatic checks found errors in the output.',
            specific_failures=[r.detail for r in hard_failures],
        )

        # Run soft eval for failure mode classification IF retries remain
        soft_results: list = []
        if retries_remaining > 0 and eval_criteria.soft_metrics:
            try:
                soft_results, soft_failure_mode = evaluate_soft_metrics(
                    task,
                    output_dict,
                    eval_criteria.soft_metrics,
                    scratch_pad,
                    tracer,
                    call_budget,
                    complexity=plan_output.complexity,
                    parent_span=_parent_span,
                    citation_context=citation_context,
                )
                if soft_failure_mode is not None:
                    failure_mode = FailureMode(
                        mode=soft_failure_mode.mode,
                        reasoning=soft_failure_mode.reasoning,
                        specific_failures=(
                            [r.detail for r in hard_failures]
                            + soft_failure_mode.specific_failures
                        ),
                    )
                    logger.info(
                        'Hard failure with soft classification: %s',
                        soft_failure_mode.mode,
                    )
            except Exception:
                logger.warning(
                    'Soft eval for hard failure classification failed — '
                    'using default bad_execution',
                    exc_info=True,
                )

        return EvaluationResult(
            passed=False,
            score=3,
            feedback=hard_feedback,
            hard_metric_results=hard_results,
            soft_metric_results=soft_results,
            failure_mode=failure_mode,
            issues=hard_issues,
        )

    # Phase 2: Soft metrics (LLM)
    soft_results, soft_failure = evaluate_soft_metrics(
        task,
        output_dict,
        eval_criteria.soft_metrics,
        scratch_pad,
        tracer,
        call_budget,
        complexity=plan_output.complexity,
        parent_span=_parent_span,
        citation_context=citation_context,
    )
    soft_failures = [r for r in soft_results if not r.passed and not r.bypass_accepted]

    passed = len(soft_failures) == 0
    score = 10 - len(soft_failures) * 2
    score = max(1, min(10, score))

    issues = [f'[{r.metric_id}] {r.reasoning}' for r in soft_failures]

    return EvaluationResult(
        passed=passed,
        score=score,
        feedback='All checks passed.' if passed else 'Soft metric failures detected.',
        hard_metric_results=hard_results,
        soft_metric_results=soft_results,
        failure_mode=soft_failure if not passed else None,
        issues=issues,
    )


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def run_task(task: TaskRequest) -> TaskResult:
    """Top-level entry point: run the lifecycle and forward the result.

    Sub-agent invocations share the parent's agent_task_id and must NOT
    push to core-api.
    """
    is_sub_agent = bool(task.input_context.get('is_sub_agent'))
    has_core_api_identity = bool(task.agent_task_id and task.auth_token)
    forward_to_core_api = has_core_api_identity and not is_sub_agent

    # Compute the deterministic workspace path so we can guarantee cleanup
    # regardless of where _run_task_inner exits (success, error, cancel).
    task_workspace = str(
        _Path(_tempfile.gettempdir()) / 'agent_workspace' / task.task_id
    )

    if forward_to_core_api:
        try:
            get_core_api_client().update_status(
                task.agent_task_id, task.auth_token, 'IN_PROGRESS'
            )
        except Exception:
            logger.debug(
                'Task %s | failed to push IN_PROGRESS', task.task_id, exc_info=True
            )

        # Fetch conversation history for multi-turn chat
        try:
            conv_history = get_core_api_client().fetch_conversation_context(
                task.agent_task_id,
                task.auth_token,
            )
            if conv_history:
                task.input_context['conversation_history'] = conv_history
                logger.info(
                    'Task %s | loaded %d prior conversation turns',
                    task.task_id,
                    len(conv_history),
                )
        except Exception:
            logger.debug(
                'Task %s | failed to fetch conversation context',
                task.task_id,
                exc_info=True,
            )

    try:
        try:
            result = _run_task_inner(task)
        except TaskCancelledException:
            logger.info(
                'Task %s | cancelled (agent token revoked) — returning early',
                task.task_id,
            )
            return TaskResult(
                task_id=task.task_id,
                status=TaskStatus.FAILED,
                error='Task cancelled by user',
            )

        if forward_to_core_api:
            try:
                _push_result_to_core_api(task, result)
            except TaskCancelledException:
                logger.info(
                    'Task %s | token revoked during result push — skipping',
                    task.task_id,
                )
            except Exception:
                logger.warning(
                    'Task %s | failed to forward result to core-api',
                    task.task_id,
                    exc_info=True,
                )
        return result
    finally:
        _cleanup_task_workspace(task_workspace, task.task_id)


# ---------------------------------------------------------------------------
# Inner lifecycle
# ---------------------------------------------------------------------------


def _initialize_execution(
    task: TaskRequest,
    tracer: Any,
) -> tuple[SkillConfig, list[dict], StructuredScratchPad, Any, CallBudget, str]:
    """Load skills, discover MCP tools, and initialize shared execution state."""
    with tracer.span('skill-load') as _skill_span:
        skill = _build_skill(task)
        # Surface skill-load metadata in the trace for observability.
        # Previously this span had empty metadata, making it impossible
        # to verify whether skills were actually loaded.
        if _skill_span is not None:
            import hashlib as _hashlib_sl

            _skill_span.metadata = {
                'allowed_tools': list(skill.allowed_tools),
                'instructions_length': len(skill.instructions),
                'instructions_hash': _hashlib_sl.sha256(
                    skill.instructions.encode()
                ).hexdigest()[:12],
            }

    logger.info('Task %s | tools=%s', task.task_id, skill.allowed_tools)

    # Resolve MCP tools (prefer pre-populated, fallback to discovery)
    mcp_tools: list[dict] = task.mcp_tools
    if mcp_tools:
        logger.info(
            'Task %s | using %d pre-populated MCP tools',
            task.task_id,
            len(mcp_tools),
        )
    elif ToolName.MCP_CLIENT in skill.allowed_tools and mcp_client.MCP_SERVER_URL:
        try:
            mcp_tools = mcp_client.list_tools(task.auth_token)
            logger.info(
                'Task %s | discovered %d MCP tools (fallback)',
                task.task_id,
                len(mcp_tools),
            )
        except Exception:
            logger.warning(
                'Task %s | MCP tool discovery failed',
                task.task_id,
                exc_info=True,
            )

    scratch_pad = StructuredScratchPad()
    task_workspace = str(
        _Path(_tempfile.gettempdir()) / 'agent_workspace' / task.task_id
    )
    download_manifest = download.DownloadManifest(
        task_id=task.task_id,
        workspace_dir=task_workspace,
    )
    call_budget = CallBudget(max_calls=300)

    return skill, mcp_tools, scratch_pad, download_manifest, call_budget, task_workspace


def _verify_cached_downloads(
    task: TaskRequest,
    download_manifest: Any,
) -> None:
    """Re-download any cached files that have gone missing."""
    if not download_manifest.entries:
        return
    missing = download_manifest.verify_downloads()
    if not missing:
        return
    logger.info(
        'Task %s | %d cached files missing — re-downloading',
        task.task_id,
        len(missing),
    )
    for key in list(missing):
        entry = download_manifest.entries[key]
        try:
            download.download_file(
                url=entry.url,
                filename=entry.filename,
                document_id=entry.document_id,
                manifest=download_manifest,
            )
        except Exception:
            logger.warning('Re-download failed: %s', key)
            del download_manifest.entries[key]


def _apply_budget_overrides(
    task: TaskRequest,
    plan_output: PlanOutput,
    call_budget: CallBudget,
) -> None:
    """Apply sub-agent budget and eval criteria overrides from parent spawner."""
    plan_output.budget = clamp_budget(plan_output.budget, plan_output.complexity)

    _budget_override = task.input_context.get('budget_override')
    if _budget_override:
        from app.schemas.types import SubAgentBudgetSlice

        _bo = SubAgentBudgetSlice(**_budget_override)
        plan_output.budget.max_tool_rounds = min(
            plan_output.budget.max_tool_rounds, _bo.max_tool_rounds
        )
        plan_output.budget.max_mcp_calls = min(
            plan_output.budget.max_mcp_calls, _bo.max_mcp_calls
        )
        plan_output.budget.max_llm_calls = min(
            plan_output.budget.max_llm_calls, _bo.max_llm_calls
        )
        plan_output.budget.timeout_seconds = min(
            plan_output.budget.timeout_seconds, _bo.timeout_seconds
        )

    _eval_override = task.input_context.get('eval_criteria_override')
    if _eval_override:
        from app.schemas.types import PlanEvalCriteria

        plan_output.eval_criteria = PlanEvalCriteria(**_eval_override)

    call_budget.max_calls = max(
        call_budget.max_calls,
        plan_output.budget.max_llm_calls,
    )


def _route_failure(
    task: TaskRequest,
    final_output: Any,
    plan_output: PlanOutput,
    scratch_pad: StructuredScratchPad,
    evaluation: EvaluationResult,
    tracer: Any,
) -> TaskResult | PriorRunContext:
    """Route an evaluation failure. Returns TaskResult for early exit, PriorRunContext for retry."""
    failure_mode = evaluation.failure_mode
    mode = failure_mode.mode if failure_mode else 'bad_plan'

    if mode in ('insufficient_tools', 'ambiguous_input'):
        result = _build_partial_result(
            task,
            final_output,
            plan_output,
            scratch_pad,
            failure_mode or FailureMode(mode=mode, reasoning='unknown'),
        )
        result.plan = plan_output
        tracer.finish(
            status=result.status,
            output=final_output,
            metadata=_build_trace_metadata(plan_output, evaluation),
        )
        return result

    # bad_plan or bad_execution → build PriorRunContext for retry
    return PriorRunContext(
        scratch_pad_state=scratch_pad.read_all(),
        failure_reasons=evaluation.issues[:10],
        failure_mode=failure_mode,
        previous_plan=plan_output,
        previous_output=final_output,
    )


def _finalize_result(
    task: TaskRequest,
    final_output: Any,
    plan_output: PlanOutput | None,
    evaluation: EvaluationResult | None,
    scratch_pad: StructuredScratchPad,
    budget_exceeded: bool,
    tracer: Any,
) -> TaskResult:
    """Build the final TaskResult after the lifecycle loop completes successfully."""
    passed = evaluation.passed if evaluation else False
    status = (
        TaskStatus.COMPLETED if passed or final_output else TaskStatus.FAILED_EVALUATION
    )
    # Attach scratch pad state for sub-agent promotion
    _final_out = final_output
    if (
        task.input_context.get('is_sub_agent')
        and scratch_pad
        and isinstance(_final_out, dict)
    ):
        _final_out['_scratch_pad_state'] = scratch_pad.read_all()

    result = TaskResult(
        task_id=task.task_id,
        status=status,
        output=_final_out,
        plan=plan_output,
        budget_exceeded=budget_exceeded,
    )
    tracer.finish(
        status=status,
        output=_final_out,
        metadata=_build_trace_metadata(plan_output, evaluation),
    )
    return result


def _run_task_inner(task: TaskRequest) -> TaskResult:  # noqa: PLR0911, PLR0915
    """Consolidated lifecycle: plan → execute → evaluate → retry/finish."""
    tracer = get_tracer(
        task_id=task.task_id,
        input_data={
            'agent_task_id': task.agent_task_id,
            'input_context_keys': list(task.input_context.keys()),
        },
    )

    plan_output: PlanOutput | None = None
    evaluation: EvaluationResult | None = None
    final_output: Any = None
    budget_exceeded = False

    try:
        (
            skill,
            mcp_tools,
            scratch_pad,
            download_manifest,
            call_budget,
            task_workspace,
        ) = _initialize_execution(task, tracer)

        prior_run_context: PriorRunContext | None = None
        max_retries = _MAX_RETRIES
        # Freeze eval criteria from the first plan so replans cannot mutate
        # the evaluation bar.  Replans change strategy, not the rubric.
        frozen_eval_criteria: PlanEvalCriteria | None = None
        # Preserve citation registry across retry attempts so that [N]
        # markers recorded in the scratch pad still resolve to their
        # original sources (chunks discovered during earlier attempts).
        _persisted_citation_registry = None
        _critique_reexecuted = False

        for attempt in range(1 + max_retries):
            attempt_label = f'attempt-{attempt + 1}'
            logger.info('Task %s | %s', task.task_id, attempt_label)

            if attempt > 0 and call_budget is not None:
                logger.info(
                    'Task %s | %s | budget state before retry: '
                    'remaining=%d, used=%d, max=%d',
                    task.task_id,
                    attempt_label,
                    call_budget.remaining,
                    call_budget.used,
                    call_budget.max_calls,
                )
                if call_budget.remaining < 5:  # noqa: PLR2004
                    logger.warning(
                        'Task %s | %s | budget nearly exhausted before '
                        'retry (%d remaining) — retry will likely fail '
                        'immediately',
                        task.task_id,
                        attempt_label,
                        call_budget.remaining,
                    )

            _verify_cached_downloads(task, download_manifest)

            # -- PLAN -------------------------------------------------------
            with tracer.span(f'planning-{attempt_label}') as plan_span:
                plan_output = planner.plan(
                    task,
                    skill,
                    tracer,
                    mcp_tools=mcp_tools,
                    call_budget=call_budget,
                    parent_span=plan_span,
                    prior_run_context=prior_run_context,
                    scratch_pad=scratch_pad,
                )
            tracer.flush()

            # Freeze eval criteria on first plan; restore on replans so the
            # replanner cannot escalate the rubric across attempts.
            if frozen_eval_criteria is None:
                frozen_eval_criteria = plan_output.eval_criteria.model_copy(deep=True)
            else:
                plan_output.eval_criteria = frozen_eval_criteria

            logger.info(
                'Task %s | %s | plan: type=%s complexity=%s unsolvable=%s',
                task.task_id,
                attempt_label,
                plan_output.task_type,
                plan_output.complexity,
                plan_output.unsolvable,
            )

            if plan_output.unsolvable:
                logger.warning(
                    'Task %s | planner marked unsolvable: %s',
                    task.task_id,
                    plan_output.unsolvable_reason,
                )
                result = TaskResult(
                    task_id=task.task_id,
                    status=TaskStatus.FAILED,
                    error=f'Task unsolvable: {plan_output.unsolvable_reason}',
                    plan=plan_output,
                )
                tracer.finish(
                    status=TaskStatus.FAILED,
                    metadata=_build_trace_metadata(plan_output),
                )
                return result

            _apply_budget_overrides(task, plan_output, call_budget)

            # -- EXECUTE ----------------------------------------------------
            with tracer.span(f'execution-{attempt_label}') as exec_span:
                evaluator_feedback_str: str | None = None
                if (
                    prior_run_context is not None
                    and prior_run_context.failure_mode is not None
                    and prior_run_context.failure_mode.mode == 'bad_execution'
                ):
                    evaluator_feedback_str = '; '.join(
                        prior_run_context.failure_reasons
                    )

                final_output, budget_exceeded, replan_requested = executor.execute(
                    plan_output,
                    task,
                    skill,
                    tracer,
                    mcp_tools=mcp_tools,
                    call_budget=call_budget,
                    parent_span=exec_span,
                    download_manifest=download_manifest,
                    scratch_pad=scratch_pad,
                    workspace_dir=task_workspace,
                    evaluator_feedback=evaluator_feedback_str,
                    citation_registry=_persisted_citation_registry,
                )
            tracer.flush()

            # Capture the citation registry for potential next attempt.
            if isinstance(final_output, dict):
                _attempt_cit_reg = final_output.get('_citation_registry')
                if _attempt_cit_reg is not None:
                    _persisted_citation_registry = _attempt_cit_reg

            if replan_requested:
                logger.info(
                    'Task %s | %s | executor requested replan',
                    task.task_id,
                    attempt_label,
                )
                if isinstance(final_output, dict):
                    final_output.pop('_citation_registry', None)
                prior_run_context = PriorRunContext(
                    scratch_pad_state=scratch_pad.read_all(),
                    failure_reasons=['Executor triggered replanning.'],
                    previous_plan=plan_output,
                    previous_output=final_output,
                )
                continue

            if budget_exceeded:
                logger.warning(
                    'Task %s | %s | budget exceeded — returning partial',
                    task.task_id,
                    attempt_label,
                )
                # Strip non-serializable internal keys before building result
                if isinstance(final_output, dict):
                    final_output.pop('_citation_registry', None)
                result = TaskResult(
                    task_id=task.task_id,
                    status=TaskStatus.COMPLETED,
                    output=final_output,
                    plan=plan_output,
                    budget_exceeded=True,
                )
                tracer.finish(
                    status=TaskStatus.COMPLETED,
                    output=final_output,
                    metadata=_build_trace_metadata(plan_output, evaluation),
                )
                return result

            # -- CRITIQUE → optional re-execution --------------------------------
            # Run a lightweight critique. If the dominant issue is a data_gap
            # (missing data that requires retrieval), re-enter the executor
            # instead of doing text-only revision. Capped at one re-execution.
            if (
                final_output is not None
                and not budget_exceeded
                and not replan_requested
            ):
                try:
                    _needs_rev, _issues, _dominant_type = critique_only(
                        final_output if isinstance(final_output, dict) else {},
                        task,
                        plan_output,
                        scratch_pad,
                        call_budget,
                        tracer=tracer,
                    )
                    if _needs_rev and _issues:
                        _remaining = call_budget.remaining if call_budget else 999
                        if (
                            _dominant_type == 'data_gap'
                            and _remaining > _CRITIQUE_REEXEC_MIN_BUDGET
                            and not _critique_reexecuted
                        ):
                            # Re-execute with critique feedback
                            logger.info(
                                'Task %s | critique found data_gap issues, '
                                're-executing (budget remaining: %d)',
                                task.task_id,
                                _remaining,
                            )
                            _critique_feedback = (
                                'CRITIQUE FEEDBACK (data gaps found):\n'
                                + '\n'.join(f'- {i}' for i in _issues[:5])
                                + '\n\nSearch for the missing data and '
                                'resubmit your output.'
                            )
                            # Capture citation registry before re-execution
                            if isinstance(final_output, dict):
                                _pre_cit = final_output.get('_citation_registry')
                                if _pre_cit is not None:
                                    _persisted_citation_registry = _pre_cit

                            with tracer.span(
                                f'reexecution-{attempt_label}'
                            ) as reexec_span:
                                (
                                    final_output,
                                    budget_exceeded,
                                    replan_requested,
                                ) = executor.execute(
                                    plan_output,
                                    task,
                                    skill,
                                    tracer,
                                    mcp_tools=mcp_tools,
                                    call_budget=call_budget,
                                    parent_span=reexec_span,
                                    download_manifest=download_manifest,
                                    scratch_pad=scratch_pad,
                                    workspace_dir=task_workspace,
                                    evaluator_feedback=_critique_feedback,
                                    citation_registry=(_persisted_citation_registry),
                                )
                            _critique_reexecuted = True
                            tracer.flush()

                            # Re-capture citation registry
                            if isinstance(final_output, dict):
                                _rc = final_output.get('_citation_registry')
                                if _rc is not None:
                                    _persisted_citation_registry = _rc
                        else:
                            # Text-only revision for non-data-gap issues
                            final_output = critique_and_revise(
                                final_output if isinstance(final_output, dict) else {},
                                task,
                                plan_output,
                                scratch_pad,
                                call_budget,
                                tracer=tracer,
                            )
                except Exception:
                    logger.warning(
                        'Critique step failed — proceeding to evaluation',
                        exc_info=True,
                    )

            # -- EVALUATE ---------------------------------------------------
            # Inject citation registry into citation_integrity hard metrics
            # so the evaluator can use set-membership instead of regex.
            _cit_reg = (
                final_output.pop('_citation_registry', None)
                if isinstance(final_output, dict)
                else None
            )
            if _cit_reg is not None:
                for _hm in plan_output.eval_criteria.hard_metrics:
                    if _hm.metric_type == 'citation_integrity':
                        _hm.check_params['_citation_registry'] = _cit_reg

            # Inject information needs registry into hard metrics.
            _info_needs_reg = (
                final_output.pop('_information_needs_registry', None)
                if isinstance(final_output, dict)
                else None
            )
            if _info_needs_reg is not None:
                # Check if the planner already created an
                # information_needs_check metric; if not, add one.
                _has_in_check = any(
                    _hm.metric_type == 'information_needs_check'
                    for _hm in plan_output.eval_criteria.hard_metrics
                )
                if not _has_in_check:
                    from app.schemas.types import HardMetric as _HardMetric

                    plan_output.eval_criteria.hard_metrics.append(
                        _HardMetric(
                            metric_id='_auto_information_needs',
                            metric_type='information_needs_check',
                            description='Verify all identified information needs are resolved',
                            check_params={},
                        )
                    )
                for _hm in plan_output.eval_criteria.hard_metrics:
                    if _hm.metric_type == 'information_needs_check':
                        _hm.check_params['_information_needs_registry'] = (
                            _info_needs_reg
                        )

            # Build citation context summary for the soft evaluator so it
            # can see what sources were actually retrieved, even when raw
            # tool results were evicted from the executor context window.
            _citation_ctx = ''
            if _cit_reg is not None and hasattr(_cit_reg, 'to_summary'):
                try:
                    _citation_ctx = _cit_reg.to_summary()
                except Exception:
                    logger.debug('Failed to build citation context', exc_info=True)

            with tracer.span(f'evaluation-{attempt_label}') as eval_span:
                evaluation = _evaluate(
                    task,
                    final_output,
                    plan_output,
                    scratch_pad,
                    tracer,
                    call_budget,
                    _parent_span=eval_span,
                    retries_remaining=max_retries - attempt,
                    citation_context=_citation_ctx,
                )
            tracer.flush()

            # Clean non-serializable registries from plan_output so they
            # don't leak into the TaskResult (PydanticSerializationError).
            if _cit_reg is not None:
                for _hm in plan_output.eval_criteria.hard_metrics:
                    _hm.check_params.pop('_citation_registry', None)
            if _info_needs_reg is not None:
                for _hm in plan_output.eval_criteria.hard_metrics:
                    _hm.check_params.pop('_information_needs_registry', None)

            logger.info(
                'Task %s | %s | evaluation: passed=%s score=%d',
                task.task_id,
                attempt_label,
                evaluation.passed,
                evaluation.score,
            )

            if evaluation.passed:
                logger.info('Task %s | evaluation passed — finishing', task.task_id)
                break

            # -- FAILURE ROUTING --------------------------------------------
            if attempt >= max_retries:
                logger.warning(
                    'Task %s | max retries reached — returning', task.task_id
                )
                break

            logger.info(
                'Task %s | %s | failure mode: %s — %s',
                task.task_id,
                attempt_label,
                evaluation.failure_mode.mode if evaluation.failure_mode else 'bad_plan',
                evaluation.issues[:3],
            )

            routing = _route_failure(
                task, final_output, plan_output, scratch_pad, evaluation, tracer
            )
            if isinstance(routing, TaskResult):
                return routing
            prior_run_context = routing

        # ---- Validate and return ------------------------------------------
        if final_output is None:
            msg = f'Execution produced no output for task {task.task_id!r}.'
            raise validator.OutputValidationError(msg)  # noqa: TRY301
        with tracer.span('validation'):
            validator.validate_output(final_output)

    except BudgetExhaustedError:
        logger.warning('Task %s | LLM call budget exhausted', task.task_id)
        # Strip non-serializable internal keys before building result
        if isinstance(final_output, dict):
            final_output.pop('_citation_registry', None)
            final_output.pop('_information_needs_registry', None)
        if plan_output is not None:
            for _hm in plan_output.eval_criteria.hard_metrics:
                _hm.check_params.pop('_citation_registry', None)
                _hm.check_params.pop('_information_needs_registry', None)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.COMPLETED,
            output=final_output,
            plan=plan_output,
            budget_exceeded=True,
        )
        tracer.finish(
            status=TaskStatus.COMPLETED,
            output=final_output,
            metadata=_build_trace_metadata(plan_output, evaluation),
        )
        return result

    except validator.OutputValidationError as exc:
        logger.exception('Task %s validation failed', task.task_id)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.FAILED,
            error=f'Validation failed: {exc}',
        )
        tracer.finish(
            status=TaskStatus.FAILED,
            metadata=_build_trace_metadata(plan_output, evaluation),
        )
        return result

    except TaskCancelledException:
        raise  # Let run_task() handle cancellation gracefully

    except Exception as exc:
        logger.exception('Task %s raised an unexpected error', task.task_id)
        result = TaskResult(
            task_id=task.task_id, status=TaskStatus.FAILED, error=str(exc)
        )
        tracer.finish(
            status=TaskStatus.FAILED,
            metadata=_build_trace_metadata(plan_output, evaluation),
        )
        return result

    else:
        return _finalize_result(
            task,
            final_output,
            plan_output,
            evaluation,
            scratch_pad,
            budget_exceeded,
            tracer,
        )
