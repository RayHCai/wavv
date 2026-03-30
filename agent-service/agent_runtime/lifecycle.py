from __future__ import annotations

import logging
from typing import Any

from agent_runtime import (
    evaluator,
    executor,
    metrics_generator,
    planner,
    reflection,
    skills,
    validator,
)
from agent_runtime.observability import AgentTracer, get_tracer
from agent_runtime.skill_config import merge_frontmatter
from agent_runtime.tools import download, mcp_client
from shared.constants import (
    MAX_LLM_CALLS_CEILING,
    TaskStatus,
    ToolName,
)
from shared.types import (
    AgentPlan,
    BudgetExhaustedError,
    CallBudget,
    EvidenceLedger,
    ScratchPad,
    SkillConfig,
    SkillFrontmatter,
    StepResult,
    TaskRequest,
    TaskResult,
)

logger = logging.getLogger(__name__)

# Internal tools that are always available regardless of skill declarations.
_BASE_TOOLS = frozenset(
    {
        'update_evidence',
        'scratch_pad',
        'search_conversation_history',
        'lookup_skill',
    }
)

# ---------------------------------------------------------------------------
# Skill-based prompt construction
# ---------------------------------------------------------------------------
# Prompts are now loaded from markdown files in agent_runtime/skills/.
# The skills module handles discovery, keyword matching, and composition.
# See agent_runtime/skills/__init__.py for details.
# ---------------------------------------------------------------------------


def _build_instructions(
    task: TaskRequest,
    tracer: AgentTracer | None = None,
    parent_span: Any | None = None,
) -> tuple[str, list[str]]:
    """Build agent instructions via rule-based skill discovery.

    Both main agents and sub-agents use keyword-based routing so
    the agent starts with relevant skills pinned upfront.  The
    ``lookup_skill`` tool remains available for mid-run discovery of
    skills not loaded initially.

    Returns
    -------
    Tuple of ``(composed_instructions, activated_folder_names)``.
    """
    task_description = task.input_context.get('task_description', '')
    return skills.discover_and_load(
        task_description=task_description,
        input_context=task.input_context,
        allowed_tools=task.allowed_tools,
        tracer=tracer,
        parent_span=parent_span,
    )


def _parse_task_overrides(task: TaskRequest) -> dict | None:
    """Extract optional skill config overrides from the task's input_context.

    The orchestrator (or external caller) may pass a ``skill_config_overrides``
    dict inside ``input_context`` to fine-tune execution for a specific task.
    Returns a raw dict (validated when merged in ``skill_config.merge_frontmatter``).
    """
    raw = task.input_context.get('skill_config_overrides')
    if not raw or not isinstance(raw, dict):
        return None
    return raw


# Default skill config — instructions are built dynamically per task.

_DEFAULT_SKILL = SkillConfig(
    allowed_tools=[
        ToolName.FILE_EXCEL,
        ToolName.FILE_WORD,
        ToolName.FILE_PDF,
        ToolName.BASH,
        ToolName.PYTHON,
        ToolName.DOWNLOAD,
        ToolName.MCP_CLIENT,
        ToolName.SPAWN_SUB_AGENT,
    ],
    instructions='',  # placeholder — replaced in _load_skill()
    output_schema={},  # populated dynamically after metrics generation
)


def _load_skill(
    task: TaskRequest,
    tracer: AgentTracer | None = None,
    parent_span: Any | None = None,
) -> tuple[SkillConfig, list[str]]:
    """Load the SkillConfig with task-level overrides and tool scoping.

    The merge chain for configuration:
        global defaults → task overrides → runtime caps

    Tool scoping follows the principle of least privilege:
        orchestrator allowed_tools & (skill required_tools | base_tools)

    Returns
    -------
    Tuple of ``(skill_config, activated_folder_names)``.
    """
    skill = _DEFAULT_SKILL
    activated_folders: list[str] = []

    # Respect the orchestrator's tool allowlist
    if task.allowed_tools:
        skill = skill.model_copy(
            update={
                'allowed_tools': [
                    t for t in skill.allowed_tools if t in task.allowed_tools
                ]
            }
        )

    # Sub-agents can override the system prompt via instructions_override
    if task.instructions_override:
        skill = skill.model_copy(update={'instructions': task.instructions_override})
    else:
        # Build instructions dynamically from the skill MD files
        instructions, activated_folders = _build_instructions(
            task, tracer=tracer, parent_span=parent_span
        )
        updates: dict[str, Any] = {'instructions': instructions}

        # Parse task-level config overrides (if any)
        task_overrides = _parse_task_overrides(task)
        overrides_fm: SkillFrontmatter | None = None
        if task_overrides:
            try:
                overrides_fm = SkillFrontmatter(**task_overrides)
            except Exception:
                logger.warning(
                    'Invalid skill_config_overrides in task %s — ignoring',
                    task.task_id,
                    exc_info=True,
                )

        # Always merge through GLOBAL_DEFAULTS so every field is non-None.
        # Task-level overrides (if any) are layered on top.
        merged_fm = merge_frontmatter(overrides_fm)
        updates['frontmatter'] = merged_fm

        # Apply model routing from merged config
        if merged_fm.models:
            updates['model_routing'] = {
                **skill.model_routing,
                **merged_fm.models,
            }

        # Apply tool scoping: if overrides declare required_tools, restrict
        if merged_fm.required_tools:
            allowed_set = set(merged_fm.required_tools) | _BASE_TOOLS
            updates['allowed_tools'] = [
                t for t in skill.allowed_tools if t in allowed_set
            ]

        skill = skill.model_copy(update=updates)

    return skill, activated_folders


def _build_trace_metadata(
    evaluation_metrics: Any | None = None,
    evaluation: Any | None = None,
) -> dict:
    """Build metadata dict for Langfuse trace finalization.

    Includes the evaluation rubric and the final evaluation result so
    every LLM call's parsed output is visible in the trace.
    """
    import contextlib

    meta: dict = {}
    if evaluation_metrics is not None:
        with contextlib.suppress(Exception):
            meta['evaluation_metrics'] = evaluation_metrics.model_dump(mode='json')
    if evaluation is not None:
        with contextlib.suppress(Exception):
            meta['final_evaluation'] = evaluation.model_dump(mode='json')
    return meta


def run_task(task: TaskRequest) -> TaskResult:  # noqa: PLR0915
    """
    Full agent lifecycle:

      1.  Receive task & load skill config
      2.  Discover MCP tool catalog
      2b. Generate evaluation metrics (pre-planning rubric)
      3.  Plan (with context manifest + optional re-plan feedback)
      3b. Validate plan before execution
      4.  Execute the plan (no per-step eval — tool reasoning only)
      5.  Evaluate final output against metrics rubric
      6.  If evaluation fails and retries remain → re-plan (go to 3)
          Maximum 2 retries after failed evaluation.
      7.  Validate schema & return
    """
    tracer = get_tracer(
        task_id=task.task_id,
        input_data={
            'agent_task_id': task.agent_task_id,
            'input_context_keys': list(task.input_context.keys()),
        },
    )

    # Pre-initialize for except paths (these may not be set if an early error occurs)
    evaluation_metrics = None
    evaluation = None
    final_output = None
    agent_plan = None
    step_results: list[StepResult] = []
    budget_exceeded = False
    task_category: str | None = None

    try:
        # ---- 1. Receive task & load skill ----------------------------------
        with tracer.span('skill-discovery') as skill_span:
            skill, activated_folders = _load_skill(
                task, tracer=tracer, parent_span=skill_span
            )

        # Use the primary activated folder as task category for reflection
        # note routing.  Fall back to a named 'unsupported' bucket rather
        # than None so out-of-scope tasks share a single named pool instead
        # of a universal null pool that evicts useful notes across all tasks.
        task_category = activated_folders[0] if activated_folders else 'unsupported'

        logger.info(
            'Task %s | tools=%s | skill_folders=%s',
            task.task_id,
            skill.allowed_tools,
            activated_folders,
        )

        # ---- 2. Compute LLM call budget (before context fetch needs it) -----
        effective_calls = min(skill.max_llm_calls, MAX_LLM_CALLS_CEILING)
        call_budget = CallBudget(max_calls=effective_calls)
        logger.info(
            'Task %s | LLM call budget: %d (cap=%d)',
            task.task_id,
            effective_calls,
            MAX_LLM_CALLS_CEILING,
        )

        # ---- 2b. Discover MCP tool catalog ------------------------------------
        # Context resolution is handled by the agent during execution.
        # The agent receives resource IDs from input_context and resolves
        # them via MCP tools autonomously.
        mcp_tools: list[dict] = []
        if ToolName.MCP_CLIENT in skill.allowed_tools and mcp_client.MCP_SERVER_URL:
            try:
                mcp_tools = mcp_client.list_tools(task.auth_token)
                logger.info(
                    'Task %s | discovered %d MCP tools',
                    task.task_id,
                    len(mcp_tools),
                )
            except Exception:
                logger.warning(
                    'Task %s | failed to list MCP tools — agent will proceed without catalog',
                    task.task_id,
                    exc_info=True,
                )

        # ---- 2e. Load reflection notes from prior runs ---------------------
        prior_notes = reflection.load_recent_notes(category=task_category)
        notes_context = reflection.format_notes_for_planner(prior_notes)
        if notes_context:
            logger.info(
                'Task %s | loaded %d reflection notes from prior runs',
                task.task_id,
                len(prior_notes),
            )
            skill = skill.model_copy(
                update={'instructions': skill.instructions + '\n\n' + notes_context}
            )

        # ---- 2f. Generate evaluation metrics (pre-execution) ---------------
        # Metrics are generated from task description + input context ONLY,
        # before the agent runs.  This ensures the rubric is independent of
        # what the agent actually produced — preventing the LLM from crafting
        # rules that its own output already satisfies.
        #
        # Side-effects:
        #   1. The dynamic output schema (expected_output_schema) is applied
        #      to skill.output_schema so the agent knows what to produce.
        #   2. T* (task-specific) rules are injected into the agent's system
        #      prompt alongside G* (general) rules so the agent can self-
        #      check and provide bypass reasoning before submission.
        with tracer.span('generate-evaluation-metrics') as metrics_span:
            evaluation_metrics = metrics_generator.generate_metrics(
                task,
                skill,
                tracer,
                parent_span=metrics_span,
                call_budget=call_budget,
                skill_frontmatter=skill.frontmatter,
                # No agent_output or evidence_ledger — rubric must be blind
                # to execution so evaluator tension is real, not circular.
            )
        logger.info(
            'Task %s | evaluation metrics (pre-execution): %d rules (%s)',
            task.task_id,
            len(evaluation_metrics.rules),
            evaluation_metrics.task_summary[:80],
        )

        # Apply schema so the agent knows the expected output structure
        if evaluation_metrics.expected_output_schema:
            skill = skill.model_copy(
                update={'output_schema': evaluation_metrics.expected_output_schema}
            )

        # ---- 2g. Inject full rubric into agent prompt ----------------------
        # G* rules are always included; T* rules are now available pre-
        # execution so the agent can self-check against the real criteria.
        from agent_runtime.metrics_generator import _GENERAL_RULES

        _task_rules = [r for r in evaluation_metrics.rules if r.rule_id.startswith('T')]
        _general_rules = _GENERAL_RULES  # deterministic, no LLM needed

        _rubric_lines = [
            f'- **[{r.rule_id}]** {r.description}' for r in _task_rules
        ] + [f'- **[{r.rule_id}]** {r.description}' for r in _general_rules]
        _static_rubric = (
            '\n\n# Evaluation Criteria\n\n'
            'Your output will be evaluated against these criteria. '
            'If you cannot satisfy a rule, include your justification in '
            'the `rule_bypass_reasoning` field of your output JSON '
            '(dict mapping rule IDs to reasoning strings).\n\n'
            + '\n'.join(_rubric_lines)
        )
        skill = skill.model_copy(
            update={'instructions': skill.instructions + _static_rubric}
        )

        # ---- 3-6. Plan → Execute → Evaluate → (Retry or Finish) ----------
        prior_eval = None
        prior_output = None
        downloaded_files_ctx: list[dict] = []
        step_exec_summary: list[dict] = []
        evidence_ledger = EvidenceLedger()  # persists across attempts via mutation
        scratch_pad = ScratchPad()  # persists across attempts via mutation

        # Persistent download manifest — survives across re-plan attempts
        import tempfile as _tempfile
        from pathlib import Path as _Path

        from agent_runtime.tools.download import DownloadManifest

        _task_workspace = str(
            _Path(_tempfile.gettempdir()) / 'agent_workspace' / task.task_id
        )
        download_manifest = DownloadManifest(
            task_id=task.task_id,
            workspace_dir=_task_workspace,
        )

        max_eval_retries = skill.frontmatter.evaluation.max_eval_retries
        for attempt in range(1 + max_eval_retries):
            attempt_label = f'attempt-{attempt + 1}'
            logger.info('Task %s | %s', task.task_id, attempt_label)

            # Verify cached downloads still exist on disk
            if download_manifest.entries:
                missing_keys = download_manifest.verify_downloads()
                if missing_keys:
                    logger.info(
                        'Task %s | %s | %d cached files missing — re-downloading',
                        task.task_id,
                        attempt_label,
                        len(missing_keys),
                    )
                    for key in list(missing_keys):
                        entry = download_manifest.entries[key]
                        try:
                            download.download_file(
                                url=entry.url,
                                filename=entry.filename,
                                document_id=entry.document_id,
                                manifest=download_manifest,
                            )
                        except Exception:
                            logger.warning(
                                'Task %s | re-download failed for %s',
                                task.task_id,
                                key,
                            )
                            del download_manifest.entries[key]

            # ---- 3. Plan ---------------------------------------------------
            # First attempt: no pre-planning LLM call — agent plans inside
            # the execution loop after inspecting actual documents.
            # Re-plan: use the planner to generate a revised strategy.
            if prior_eval is not None:
                with tracer.span(f'replanning-{attempt_label}') as planning_span:
                    agent_plan = planner.plan(
                        task,
                        skill,
                        tracer,
                        parent_span=planning_span,
                        prior_evaluation=prior_eval,
                        prior_output=prior_output,
                        mcp_tools=mcp_tools,
                        call_budget=call_budget,
                        downloaded_files=downloaded_files_ctx,
                        step_execution_summary=step_exec_summary,
                        evidence_ledger=evidence_ledger,
                        scratch_pad=scratch_pad,
                    )
                logger.info(
                    'Task %s | %s | replan generated (%d chars)',
                    task.task_id,
                    attempt_label,
                    len(agent_plan.plan_text),
                )
            else:
                agent_plan = AgentPlan(task_id=task.task_id, plan_text='')
                logger.info(
                    'Task %s | %s | agent will plan-as-it-goes during execution',
                    task.task_id,
                    attempt_label,
                )

            # ---- 4. Execute ------------------------------------------------
            with tracer.span(f'execution-{attempt_label}') as exec_span:
                step_results, final_output, budget_exceeded = executor.execute(
                    agent_plan,
                    task,
                    skill,
                    tracer,
                    mcp_tools=mcp_tools,
                    call_budget=call_budget,
                    parent_span=exec_span,
                    prior_attempt_output=prior_output,
                    evidence_ledger=evidence_ledger,
                    download_manifest=download_manifest,
                    scratch_pad=scratch_pad,
                    workspace_dir=_task_workspace,
                )
            if budget_exceeded:
                logger.warning(
                    'Task %s | %s | execution budget exceeded — returning partial result',
                    task.task_id,
                    attempt_label,
                )

            # ---- 5. Evaluate final output against metrics rubric -----------
            # Rubric was generated pre-execution (step 2f) and is reused
            # across all attempts — independent of what the agent produced.
            with tracer.span(f'evaluation-{attempt_label}') as eval_span:
                evaluation = evaluator.evaluate(
                    task,
                    skill,
                    final_output,
                    step_results,
                    tracer,
                    parent_span=eval_span,
                    call_budget=call_budget,
                    _budget_exceeded=budget_exceeded,
                    evidence_ledger=evidence_ledger,
                    evaluation_metrics=evaluation_metrics,
                    passing_score=skill.frontmatter.evaluation.passing_score,
                )
            logger.info(
                'Task %s | %s | evaluation: passed=%s score=%d/10',
                task.task_id,
                attempt_label,
                evaluation.passed,
                evaluation.score,
            )
            if evaluation.rule_results:
                failed_ids = [
                    rr.rule_id
                    for rr in evaluation.rule_results
                    if not rr.passed and not rr.agent_bypass_accepted
                ]
                bypassed_ids = [
                    rr.rule_id
                    for rr in evaluation.rule_results
                    if rr.agent_bypass_accepted
                ]
                if failed_ids:
                    logger.info(
                        'Task %s | %s | failed rules: %s',
                        task.task_id,
                        attempt_label,
                        failed_ids,
                    )
                if bypassed_ids:
                    logger.info(
                        'Task %s | %s | bypassed rules (accepted): %s',
                        task.task_id,
                        attempt_label,
                        bypassed_ids,
                    )

            # ---- 6. Decide: retry or finish --------------------------------

            # No-output: allow one retry, then hard-fail
            if getattr(evaluation, 'reason_code', None) == 'no_output_captured':
                if attempt < 1:
                    logger.warning(
                        'Task %s | %s | no output captured — allowing one retry',
                        task.task_id,
                        attempt_label,
                    )
                    prior_eval = evaluation
                    prior_output = None
                    downloaded_files_ctx = download_manifest.to_context_list()
                    step_exec_summary = [
                        {
                            'success': sr.success,
                            'had_useful_output': (
                                sr.output is not None and str(sr.output).strip() != ''
                            ),
                            'error': sr.error,
                        }
                        for sr in step_results
                    ]
                    continue
                logger.warning(
                    'Task %s | %s | no output captured after retry — terminating',
                    task.task_id,
                    attempt_label,
                )
                result = TaskResult(
                    task_id=task.task_id,
                    status=TaskStatus.FAILED,
                    output=final_output,
                    error=(
                        'No output captured after execution and retry. The agent '
                        'failed to produce any structured output despite all '
                        'fallback capture mechanisms.'
                    ),
                    plan=agent_plan,
                    step_results=step_results,
                    budget_exceeded=budget_exceeded,
                )
                try:
                    reflection.reflect(
                        task.task_id,
                        task.agent_task_id,
                        agent_plan,
                        evaluation,
                        evaluation_metrics,
                        tracer,
                        call_budget,
                        model=skill.resolve_model('reflect'),
                        task_category=task_category,
                    )
                except Exception:
                    logger.debug('Reflection failed (no-output path)', exc_info=True)
                tracer.finish(
                    status=TaskStatus.FAILED,
                    output=final_output,
                    metadata=_build_trace_metadata(evaluation_metrics, evaluation),
                )
                return result

            if evaluation.passed:
                logger.info('Task %s | evaluation passed — finishing', task.task_id)
                break

            if attempt < max_eval_retries:
                logger.info(
                    'Task %s | evaluation failed — retrying (attempt %d/%d, issues: %s)',
                    task.task_id,
                    attempt + 1,
                    max_eval_retries,
                    evaluation.issues,
                )

                # Build carry-forward context for re-plan (from manifest)
                downloaded_files_ctx = download_manifest.to_context_list()

                step_exec_summary = [
                    {
                        'success': sr.success,
                        'had_useful_output': (
                            sr.output is not None and str(sr.output).strip() != ''
                        ),
                        'error': sr.error,
                    }
                    for sr in step_results
                ]

                prior_eval = evaluation
                prior_output = final_output
            else:
                logger.warning(
                    'Task %s | max evaluation retries reached — returning FAILED_EVALUATION',
                    task.task_id,
                )
                result = TaskResult(
                    task_id=task.task_id,
                    status=TaskStatus.FAILED_EVALUATION,
                    output=final_output,
                    error=f'Evaluation failed after {max_eval_retries + 1} attempts: '
                    + '; '.join(evaluation.issues[:5]),
                    plan=agent_plan,
                    step_results=step_results,
                    budget_exceeded=budget_exceeded,
                )
                # Post-run reflection (non-blocking)
                try:
                    reflection.reflect(
                        task.task_id,
                        task.agent_task_id,
                        agent_plan,
                        evaluation,
                        evaluation_metrics,
                        tracer,
                        call_budget,
                        model=skill.resolve_model('reflect'),
                        task_category=task_category,
                    )
                except Exception:
                    logger.debug(
                        'Reflection failed (FAILED_EVALUATION path)', exc_info=True
                    )
                tracer.finish(
                    status=TaskStatus.FAILED_EVALUATION,
                    output=final_output,
                    metadata=_build_trace_metadata(evaluation_metrics, evaluation),
                )
                return result

        # ---- 7. Validate schema --------------------------------------------
        if final_output is None:
            msg = (
                f'Execution produced no output for task {task.task_id!r}. '
                'All steps may have failed or returned empty results.'
            )
            raise validator.OutputValidationError(msg)  # noqa: TRY301
        with tracer.span('validation'):
            validator.validate_output(final_output, skill)

    except BudgetExhaustedError:
        logger.warning('Task %s | LLM call budget exhausted', task.task_id)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.COMPLETED,
            output=final_output,
            plan=agent_plan,
            step_results=step_results,
            budget_exceeded=True,
        )
        # Post-run reflection (non-blocking)
        try:
            reflection.reflect(
                task.task_id,
                task.agent_task_id,
                agent_plan,
                evaluation,
                evaluation_metrics,
                tracer,
                call_budget,
                model=skill.resolve_model('reflect'),
                task_category=task_category,
            )
        except Exception:
            logger.debug('Reflection failed (budget-exhausted path)', exc_info=True)
        tracer.finish(
            status=TaskStatus.COMPLETED,
            output=final_output,
            metadata=_build_trace_metadata(evaluation_metrics, evaluation),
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
            metadata=_build_trace_metadata(evaluation_metrics, evaluation),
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
            metadata=_build_trace_metadata(evaluation_metrics, evaluation),
        )
        return result

    else:
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.COMPLETED,
            output=final_output,
            plan=agent_plan,
            step_results=step_results,
            budget_exceeded=budget_exceeded,
        )
        # Post-run reflection (non-blocking)
        try:
            reflection.reflect(
                task.task_id,
                task.agent_task_id,
                agent_plan,
                evaluation,
                evaluation_metrics,
                tracer,
                call_budget,
                model=skill.resolve_model('reflect'),
                task_category=task_category,
            )
        except Exception:
            logger.debug('Reflection failed (success path)', exc_info=True)
        tracer.finish(
            status=TaskStatus.COMPLETED,
            output=final_output,
            metadata=_build_trace_metadata(evaluation_metrics, evaluation),
        )
        return result
