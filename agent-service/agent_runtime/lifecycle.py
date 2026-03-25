from __future__ import annotations

import logging
from typing import Any

import anthropic

from agent_runtime import (
    evaluator,
    executor,
    metrics_generator,
    plan_validator,
    planner,
    reflection,
    skills,
    validator,
)
from agent_runtime.observability import get_tracer
from agent_runtime.prompt_loader import load_prompt
from agent_runtime.tools import download, mcp_client
from shared.constants import (
    MAX_LLM_CALLS_CEILING,
    TaskStatus,
    ToolName,
)
from shared.types import (
    BudgetExhaustedError,
    CallBudget,
    EvidenceLedger,
    ScratchPad,
    SelfEvaluation,
    SkillConfig,
    StepResult,
    TaskRequest,
    TaskResult,
)

logger = logging.getLogger(__name__)

_DEFAULT_max_eval_retries = 2  # at most 2 retries after failed evaluation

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


def _build_instructions(task: TaskRequest) -> tuple[str, list[str]]:
    """Build agent instructions via dynamic LLM-based skill discovery.

    Both main agents and sub-agents use LLM-routed skill discovery so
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


def _load_skill(task: TaskRequest) -> tuple[SkillConfig, list[str]]:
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
        instructions, activated_folders = _build_instructions(task)
        updates: dict[str, Any] = {'instructions': instructions}

        # Apply task-level config overrides (if any)
        task_overrides = _parse_task_overrides(task)
        if task_overrides:
            from agent_runtime.skill_config import merge_frontmatter
            from shared.types import SkillFrontmatter

            try:
                overrides_fm = SkillFrontmatter(**task_overrides)
            except Exception:
                logger.warning(
                    'Invalid skill_config_overrides in task %s — ignoring',
                    task.task_id,
                    exc_info=True,
                )
                overrides_fm = None

            if overrides_fm is not None:
                merged_fm = merge_frontmatter(overrides_fm)
                updates['frontmatter'] = merged_fm

                # Apply model routing from overrides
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


# ---------------------------------------------------------------------------
# Post-plan skill reconciliation
# ---------------------------------------------------------------------------

_RECONCILE_TOOL: dict = {
    'name': 'check_skill_gaps',
    'description': 'Report any capability gaps between the plan and loaded skills.',
    'input_schema': {
        'type': 'object',
        'properties': {
            'gaps': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'properties': {
                        'capability': {
                            'type': 'string',
                            'description': 'What capability the plan needs',
                        },
                        'lookup_query': {
                            'type': 'string',
                            'description': 'Query to find the right skill',
                        },
                    },
                    'required': ['capability', 'lookup_query'],
                },
            },
        },
        'required': ['gaps'],
    },
}


def _reconcile_skills(
    plan_text: str,
    loaded_folders: list[str],
    skill: SkillConfig,
    call_budget: CallBudget,
) -> SkillConfig:
    """Check if the plan references capabilities not covered by loaded skills.

    If gaps are found, calls ``lookup_skill()`` to load missing skills and
    appends them to the skill instructions.  Returns an updated SkillConfig.
    This is a lightweight Haiku call — failures are non-fatal.
    """
    reconciler_system = load_prompt('skill_reconciler')
    user_msg = (
        f'## Plan\n{plan_text}\n\n'
        f'## Loaded skill folders\n{", ".join(loaded_folders) or "(none)"}'
    )

    client = anthropic.Anthropic()
    response = client.messages.create(
        model='claude-haiku-4-5-20251001',
        max_tokens=256,
        system=reconciler_system,
        tools=[_RECONCILE_TOOL],
        tool_choice={'type': 'any'},
        messages=[{'role': 'user', 'content': user_msg}],
    )
    call_budget.consume()

    gaps: list[dict] = []
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'check_skill_gaps':
            gaps = block.input.get('gaps', [])
            break

    if not gaps:
        logger.info('Skill reconciliation: no gaps found')
        return skill

    # Load missing skills via lookup_skill
    additional_parts: list[str] = []
    for gap in gaps:
        query = gap.get('lookup_query', '')
        if not query:
            continue
        logger.info(
            'Skill reconciliation: loading skill for gap=%r query=%r',
            gap.get('capability', ''),
            query,
        )
        content = skills.lookup_skill(query)
        if content:
            additional_parts.append(content)

    if additional_parts:
        extra = '\n\n---\n\n'.join(additional_parts)
        # Append before the evaluation criteria section (if present)
        parts = skill.instructions.split('\n\n# Evaluation Criteria\n\n', 1)
        if len(parts) == 2:  # noqa: PLR2004
            updated = (
                parts[0]
                + '\n\n---\n\n'
                + extra
                + '\n\n# Evaluation Criteria\n\n'
                + parts[1]
            )
        else:
            updated = skill.instructions + '\n\n---\n\n' + extra
        skill = skill.model_copy(update={'instructions': updated})
        logger.info(
            'Skill reconciliation: injected %d additional skill sections (%d chars)',
            len(additional_parts),
            len(extra),
        )

    return skill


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

    try:
        # ---- 1. Receive task & load skill ----------------------------------
        skill, activated_folders = _load_skill(task)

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
        prior_notes = reflection.load_recent_notes()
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

        # ---- 2f. Generate evaluation metrics (pre-planning) ---------------
        with tracer.span('generate-evaluation-metrics') as metrics_span:
            evaluation_metrics = metrics_generator.generate_metrics(
                task,
                skill,
                tracer,
                parent_span=metrics_span,
                call_budget=call_budget,
                skill_frontmatter=skill.frontmatter,
            )
        logger.info(
            'Task %s | evaluation metrics: %d rules (%s)',
            task.task_id,
            len(evaluation_metrics.rules),
            evaluation_metrics.task_summary[:80],
        )

        # Apply dynamically generated output schema to the skill config
        if evaluation_metrics.expected_output_schema:
            skill = skill.model_copy(
                update={'output_schema': evaluation_metrics.expected_output_schema}
            )
            logger.info(
                'Task %s | dynamic output schema: %d required fields',
                task.task_id,
                len(evaluation_metrics.expected_output_schema.get('required', [])),
            )

        # ---- 2f. Inject evaluation metrics into agent system prompt -------
        # The agent needs to know the evaluation criteria so it can provide
        # bypass reasoning when a rule cannot be satisfied.
        metrics_prompt = (
            '\n\n# Evaluation Criteria\n\n'
            'Your output will be evaluated against the following rubric. '
            'If you cannot satisfy a rule, you MUST record your justification '
            'in the `rule_bypass_reasoning` field of your output JSON. '
            'This field is a dict mapping rule IDs to reasoning strings. '
            'Example: `"rule_bypass_reasoning": {"G2": "This task does not '
            'produce structured data, so the schema completeness rule does not apply."}`\n\n'
            'Only include entries for rules you are intentionally bypassing. '
            'The evaluator will review your reasoning and decide whether the '
            'bypass is justified.\n\n' + evaluation_metrics.to_prompt()
        )
        skill = skill.model_copy(
            update={'instructions': skill.instructions + metrics_prompt}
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

        max_eval_retries = (
            skill.frontmatter.evaluation.max_eval_retries or _DEFAULT_max_eval_retries
        )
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
            with tracer.span(f'planning-{attempt_label}') as planning_span:
                agent_plan = planner.plan(
                    task,
                    skill,
                    tracer,
                    parent_span=planning_span,
                    prior_evaluation=prior_eval,
                    prior_output=prior_output,
                    mcp_tools=mcp_tools,
                    call_budget=call_budget,
                    downloaded_files=downloaded_files_ctx
                    if prior_eval is not None
                    else None,
                    step_execution_summary=step_exec_summary
                    if prior_eval is not None
                    else None,
                    evidence_ledger=evidence_ledger if prior_eval is not None else None,
                    scratch_pad=scratch_pad if prior_eval is not None else None,
                )
            logger.info(
                'Task %s | %s | plan generated (%d chars)',
                task.task_id,
                attempt_label,
                len(agent_plan.plan_text),
            )

            # ---- 3b. Validate plan before execution -------------------------
            plan_errors = plan_validator.validate_plan(
                agent_plan.plan_text,
                input_context=task.input_context,
                allowed_tools=skill.allowed_tools,
                skill_frontmatter=skill.frontmatter,
            )
            if plan_errors:
                logger.warning(
                    'Task %s | %s | plan validation failed: %s',
                    task.task_id,
                    attempt_label,
                    plan_errors,
                )
                # Feed errors back to the planner for a revised plan
                prior_eval = SelfEvaluation(
                    passed=False,
                    score=1,
                    feedback='Plan failed pre-execution validation: '
                    + '; '.join(plan_errors),
                    issues=plan_errors,
                )
                prior_output = None
                continue

            # ---- 3b2. Post-plan skill reconciliation -------------------------
            with tracer.span(f'skill-reconciliation-{attempt_label}'):
                try:
                    skill = _reconcile_skills(
                        plan_text=agent_plan.plan_text,
                        loaded_folders=activated_folders,
                        skill=skill,
                        call_budget=call_budget,
                    )
                except Exception:
                    logger.warning(
                        'Task %s | %s | skill reconciliation failed — continuing with existing skills',
                        task.task_id,
                        attempt_label,
                        exc_info=True,
                    )

            # ---- 3c. Augment evaluation rubric with plan-derived criteria ----
            with tracer.span(f'augment-metrics-{attempt_label}') as aug_span:
                new_rules = metrics_generator.augment_metrics(
                    agent_plan.plan_text,
                    evaluation_metrics,
                    tracer,
                    parent_span=aug_span,
                    call_budget=call_budget,
                    model=skill.resolve_model('augment'),
                )
            if new_rules:
                logger.info(
                    'Task %s | %s | augmented rubric with %d plan-derived rules',
                    task.task_id,
                    attempt_label,
                    len(new_rules),
                )
                # Re-inject updated rubric into agent system prompt
                metrics_prompt = (
                    '\n\n# Evaluation Criteria\n\n'
                    'Your output will be evaluated against the following rubric. '
                    'If you cannot satisfy a rule, you MUST record your justification '
                    'in the `rule_bypass_reasoning` field of your output JSON. '
                    'This field is a dict mapping rule IDs to reasoning strings. '
                    'Example: `"rule_bypass_reasoning": {"G2": "This task does not '
                    'produce structured data, so the schema completeness rule does not apply."}`\n\n'
                    'Only include entries for rules you are intentionally bypassing. '
                    'The evaluator will review your reasoning and decide whether the '
                    'bypass is justified.\n\n' + evaluation_metrics.to_prompt()
                )
                skill = skill.model_copy(
                    update={
                        'instructions': (
                            skill.instructions.split('\n\n# Evaluation Criteria\n\n')[0]
                            + metrics_prompt
                        )
                    }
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
            )
        except Exception:
            logger.debug('Reflection failed (success path)', exc_info=True)
        tracer.finish(
            status=TaskStatus.COMPLETED,
            output=final_output,
            metadata=_build_trace_metadata(evaluation_metrics, evaluation),
        )
        return result
