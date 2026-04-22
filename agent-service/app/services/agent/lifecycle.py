"""Agent lifecycle — plan → execute → evaluate → retry/finish.

New architecture: the planner subsumes classification, budgeting, skill
selection, and evaluation criteria generation.  The evaluator is hybrid
(programmatic hard metrics first, then LLM soft metrics).  Failure mode
classification drives retry routing.
"""

from __future__ import annotations

import contextlib
import logging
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
    PlanOutput,
    PriorRunContext,
    SkillConfig,
    StructuredScratchPad,
    TaskRequest,
    TaskResult,
)
from app.services.agent import executor, planner, skills, validator
from app.services.agent.core_api_client import get_core_api_client
from app.services.agent.hard_evaluator import evaluate_hard_metrics
from app.services.agent.observability import get_tracer
from app.services.agent.skill_config import clamp_budget
from app.services.agent.soft_evaluator import evaluate_soft_metrics
from app.services.agent.tools import download, mcp_client

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Lifecycle constants
# ---------------------------------------------------------------------------

_MAX_RETRIES: int = 2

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
]

_AGENT_OUTPUT_SCHEMA: dict[str, Any] = AgentOutput.model_json_schema()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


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
    """Coerce the agent's final output into a string for core-api submission."""
    import json as _json

    if final_output is None:
        return ''
    if isinstance(final_output, str):
        return final_output
    try:
        return _json.dumps(final_output, default=str)
    except Exception:
        return str(final_output)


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

    is_success = result.status == TaskStatus.COMPLETED
    is_partial = result.status == TaskStatus.PARTIAL

    # Extract enriched citations before serializing the output so the
    # payload key doesn't leak into the output string.
    citations_payload = None
    if isinstance(result.output, dict):
        citations_payload = result.output.pop('_citations_payload', None)

    output_str = _serialize_final_output(result.output)

    if task.streaming:
        try:
            event = 'done' if (is_success or is_partial) else 'error'
            payload: dict[str, Any] = {
                'agentTaskId': task.agent_task_id,
                'status': result.status,
            }
            if is_success or is_partial:
                payload['output'] = output_str
                if is_partial and result.partial_result:
                    payload['partial'] = True
                    payload['gaps'] = [
                        g.model_dump() for g in result.partial_result.gaps
                    ]
                    payload['confidence'] = result.partial_result.overall_confidence
            else:
                payload['error'] = result.error or 'Task failed'
            core_api.push_stream_event(
                task.agent_task_id, task.auth_token, event, payload
            )
        except Exception:
            logger.debug('Failed to push terminal stream event', exc_info=True)

    try:
        if (is_success or is_partial) and output_str:
            core_api.submit_response(
                task.agent_task_id,
                task.auth_token,
                output=output_str,
                citations=citations_payload,
            )
        else:
            core_api.update_status(task.agent_task_id, task.auth_token, 'FAILED')
    except Exception:
        logger.debug('Failed to submit final response to core-api', exc_info=True)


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


def _build_partial_result(
    task: TaskRequest,
    final_output: Any,
    plan_output: PlanOutput,
    scratch_pad: StructuredScratchPad,
    failure_mode: FailureMode,
) -> TaskResult:
    """Build a TaskResult with structured partial results instead of a flat FAILED.

    Extracts whatever output exists, enumerates gaps from the scratch pad and
    eval criteria, and returns PARTIAL status when the output is usable.
    """
    # Determine gap reason from failure mode
    _gap_reason = Literal[
        'data_not_found', 'tool_unavailable', 'ambiguous_input', 'low_confidence'
    ]
    reason_map: dict[str, _gap_reason] = {
        'insufficient_tools': 'tool_unavailable',
        'ambiguous_input': 'ambiguous_input',
        'bad_plan': 'data_not_found',
        'bad_execution': 'data_not_found',
    }
    gap_reason: _gap_reason = reason_map.get(failure_mode.mode, 'data_not_found')

    # Build gaps from scratch pad open_questions
    gaps: list[GapEntry] = []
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

    # Build gaps from missing required fields (form_completeness hard metrics)
    output_dict = (
        final_output
        if isinstance(final_output, dict)
        else {'output_text': str(final_output) if final_output else ''}
    )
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

    # Add specific failures as gaps
    for sf in failure_mode.specific_failures:
        gaps.append(
            GapEntry(
                field_path='unknown',
                description=sf,
                reason=gap_reason,
            )
        )

    # Compute completeness from extracted values vs expected fields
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
    completeness = min(1.0, ev_count / expected)

    # Confidence from completeness
    _confidence = Literal['high', 'medium', 'low', 'very_low']
    confidence: _confidence
    if completeness > 0.7:  # noqa: PLR2004
        confidence = 'medium'
    elif completeness > 0.4:  # noqa: PLR2004
        confidence = 'low'
    else:
        confidence = 'very_low'

    usable = completeness > 0.3  # noqa: PLR2004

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
    hard_results = evaluate_hard_metrics(
        output_dict, eval_criteria.hard_metrics, scratch_pad
    )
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

    result = _run_task_inner(task)

    if forward_to_core_api:
        try:
            _push_result_to_core_api(task, result)
        except Exception:
            logger.warning(
                'Task %s | failed to forward result to core-api',
                task.task_id,
                exc_info=True,
            )
    return result


# ---------------------------------------------------------------------------
# Inner lifecycle
# ---------------------------------------------------------------------------


def _run_task_inner(task: TaskRequest) -> TaskResult:  # noqa: PLR0911, PLR0915
    """Consolidated lifecycle:

    1. Load skills + discover MCP tools
    2. Build SkillConfig
    3. Initialize scratch pad, download manifest, call budget
    4. Plan → Execute → Evaluate loop (max retries with failure routing):
       a. PLAN → PlanOutput (early exit if unsolvable)
       b. Clamp budget
       c. EXECUTE → (output, budget_exceeded, replan_requested)
       d. EVALUATE → EvaluationResult (hard then soft)
       e. Route on failure mode:
          - bad_plan → replan (counts as retry)
          - bad_execution → re-execute with feedback (counts as retry)
          - insufficient_tools → early return
          - ambiguous_input → early return with clarification
    5. Validate and return
    """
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
        # ---- 1. Load skills + build config ---------------------------------
        with tracer.span('skill-load'):
            skill = _build_skill(task)

        logger.info('Task %s | tools=%s', task.task_id, skill.allowed_tools)

        # ---- 2. Discover MCP tools -----------------------------------------
        mcp_tools: list[dict] = []
        if ToolName.MCP_CLIENT in skill.allowed_tools and mcp_client.MCP_SERVER_URL:
            try:
                mcp_tools = mcp_client.list_tools(task.auth_token)
                logger.info(
                    'Task %s | discovered %d MCP tools', task.task_id, len(mcp_tools)
                )
            except Exception:
                logger.warning(
                    'Task %s | MCP tool discovery failed',
                    task.task_id,
                    exc_info=True,
                )

        # ---- 3. Initialize shared state ------------------------------------
        scratch_pad = StructuredScratchPad()

        task_workspace = str(
            _Path(_tempfile.gettempdir()) / 'agent_workspace' / task.task_id
        )
        download_manifest = download.DownloadManifest(
            task_id=task.task_id,
            workspace_dir=task_workspace,
        )

        # Call budget starts with a generous default; the planner's budget
        # allocation will be clamped by safety caps but the CallBudget
        # tracks total LLM calls across all phases.
        call_budget = CallBudget(max_calls=300)

        # ---- 4. Plan → Execute → Evaluate loop ----------------------------
        prior_run_context: PriorRunContext | None = None
        max_retries = _MAX_RETRIES

        for attempt in range(1 + max_retries):
            attempt_label = f'attempt-{attempt + 1}'
            logger.info('Task %s | %s', task.task_id, attempt_label)

            # -- Verify cached downloads ---
            if download_manifest.entries:
                missing = download_manifest.verify_downloads()
                if missing:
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

            # -- 4a. PLAN ---------------------------------------------------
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

            logger.info(
                'Task %s | %s | plan: type=%s complexity=%s unsolvable=%s',
                task.task_id,
                attempt_label,
                plan_output.task_type,
                plan_output.complexity,
                plan_output.unsolvable,
            )

            # Early exit: unsolvable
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

            # -- 4b. Clamp budget to safety caps ----------------------------
            plan_output.budget = clamp_budget(
                plan_output.budget, plan_output.complexity
            )

            # Apply sub-agent budget override (set by parent spawner)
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

            # Apply sub-agent eval criteria override (set by parent spawner)
            _eval_override = task.input_context.get('eval_criteria_override')
            if _eval_override:
                from app.schemas.types import PlanEvalCriteria

                plan_output.eval_criteria = PlanEvalCriteria(**_eval_override)

            # Update call budget ceiling from planner allocation
            call_budget.max_calls = max(
                call_budget.max_calls,
                plan_output.budget.max_llm_calls,
            )

            # -- 4c. EXECUTE ------------------------------------------------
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
                )

            # Replan requested by executor (trigger fired) — not a retry
            if replan_requested:
                logger.info(
                    'Task %s | %s | executor requested replan',
                    task.task_id,
                    attempt_label,
                )
                prior_run_context = PriorRunContext(
                    scratch_pad_state=scratch_pad.read_all(),
                    failure_reasons=['Executor triggered replanning.'],
                    previous_plan=plan_output,
                    previous_output=final_output,
                )
                continue

            # Budget exceeded — return partial
            if budget_exceeded:
                logger.warning(
                    'Task %s | %s | budget exceeded — returning partial',
                    task.task_id,
                    attempt_label,
                )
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

            # -- 4d. EVALUATE -----------------------------------------------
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
                )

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

            # -- 4e. Failure mode routing -----------------------------------
            if attempt >= max_retries:
                logger.warning(
                    'Task %s | max retries reached — returning',
                    task.task_id,
                )
                break

            failure_mode = evaluation.failure_mode
            mode = failure_mode.mode if failure_mode else 'bad_plan'

            logger.info(
                'Task %s | %s | failure mode: %s — %s',
                task.task_id,
                attempt_label,
                mode,
                evaluation.issues[:3],
            )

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

            # bad_plan or bad_execution → build PriorRunContext and retry
            prior_run_context = PriorRunContext(
                scratch_pad_state=scratch_pad.read_all(),
                failure_reasons=evaluation.issues[:10],
                failure_mode=failure_mode,
                previous_plan=plan_output,
                previous_output=final_output,
            )

        # ---- 5. Validate and return ----------------------------------------
        if final_output is None:
            msg = f'Execution produced no output for task {task.task_id!r}.'
            raise validator.OutputValidationError(msg)  # noqa: TRY301
        with tracer.span('validation'):
            validator.validate_output(final_output, skill)

    except BudgetExhaustedError:
        logger.warning('Task %s | LLM call budget exhausted', task.task_id)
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

    except Exception as exc:
        logger.exception('Task %s raised an unexpected error', task.task_id)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.FAILED,
            error=str(exc),
        )
        tracer.finish(
            status=TaskStatus.FAILED,
            metadata=_build_trace_metadata(plan_output, evaluation),
        )
        return result

    else:
        passed = evaluation.passed if evaluation else False
        status = (
            TaskStatus.COMPLETED
            if passed or final_output
            else TaskStatus.FAILED_EVALUATION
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
