from __future__ import annotations

import logging

from agent_runtime import (
    context,
    evaluator,
    executor,
    plan_validator,
    planner,
    skills,
    validator,
)
from agent_runtime.observability import get_tracer
from agent_runtime.tools import download, mcp_client
from shared.constants import (
    COMPLEXITY_BUDGET_MULTIPLIERS,
    MAX_LLM_CALLS_CEILING,
    Complexity,
    TaskStatus,
    ToolName,
)
from shared.schemas import SKILL_OUTPUT_SCHEMAS
from shared.types import (
    BudgetExhaustedError,
    CallBudget,
    ContextManifestEntry,
    EvidenceLedger,
    SelfEvaluation,
    SkillConfig,
    StepResult,
    TaskRequest,
    TaskResult,
)

logger = logging.getLogger(__name__)

MAX_REVISIONS = 2  # at most 2 re-plan cycles (3 total attempts)

_HIGH_DOC_COUNT_THRESHOLD = 8
_MEDIUM_DOC_COUNT_THRESHOLD = 5

# ---------------------------------------------------------------------------
# Skill-based prompt construction
# ---------------------------------------------------------------------------
# Prompts are now loaded from markdown files in agent_runtime/skills/.
# The skills module handles discovery, keyword matching, and composition.
# See agent_runtime/skills/__init__.py for details.
# ---------------------------------------------------------------------------


def _build_instructions(task: TaskRequest, *, role: str | None = None) -> str:
    """Build agent instructions by discovering relevant skills.

    Parameters
    ----------
    task:
        The task request (provides description + input_context for keyword
        matching).
    role:
        Optional role identifier for sub-agents (``"analysis"``,
        ``"drafting"``, ``"research"``).  When set, uses deterministic
        folder activation instead of keyword matching.
    """
    description = task.input_context.get('task_description', '')
    return skills.discover_and_load(
        task_description=description,
        input_context=task.input_context,
        role=role,
        allowed_tools=task.allowed_tools,
    )


def _build_role_instructions(role: str) -> str:
    """Build instructions for a specific role (used by sub-agent registry).

    Falls back to full skill discovery with the role as the only context.
    """
    return skills.discover_and_load(
        task_description=role,
        input_context={},
        role=role,
    )


# Registry mapping prompt IDs to instruction builders (used by sub-agent spawning).
# Lazily evaluated: each call rebuilds from the skills folder so edits to
# skill markdown files take effect without restarting the process.
def get_prompt_for_role(role: str) -> str | None:
    """Look up instructions for a sub-agent role from the skills folder."""
    valid_roles = skills.get_role_folders()
    if role not in valid_roles:
        return None
    return _build_role_instructions(role)


# Backward-compatible registry dict (lazy wrapper).
class _PromptRegistry(dict):
    """Dict-like that builds role prompts on access from the skills folder."""

    _valid_roles = ('analysis', 'drafting', 'research')

    def __contains__(self, key: object) -> bool:
        return key in self._valid_roles

    def __getitem__(self, key: str) -> str:
        result = get_prompt_for_role(key)
        if result is None:
            raise KeyError(key)
        return result

    def get(self, key: str, default: str | None = None) -> str | None:  # type: ignore[override]
        result = get_prompt_for_role(key)
        return result if result is not None else default

    def keys(self):
        return self._valid_roles


TAX_PROMPT_REGISTRY: dict[str, str] = _PromptRegistry()  # type: ignore[assignment]


# Default skill config — instructions are built dynamically per task.
# The static default uses a full discovery with no role filter as fallback.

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
    output_schema=SKILL_OUTPUT_SCHEMAS['tax_notice_creation'],
    min_complexity=Complexity.MEDIUM,
)


def _load_skill(task: TaskRequest) -> SkillConfig:
    """
    Load the SkillConfig, then restrict its allowed_tools to the intersection
    of the skill's tools and the orchestrator's allowed_tools list (principle
    of least privilege).

    Instructions are built dynamically from the skills folder based on
    task context and role.
    """
    skill = _DEFAULT_SKILL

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
        # Build instructions dynamically from the skills folder
        role = (
            task.input_context.get('sub_agent_phase')
            if task.input_context.get('is_sub_agent')
            else None
        )
        instructions = _build_instructions(task, role=role)
        skill = skill.model_copy(update={'instructions': instructions})

    return skill


# Item 4: Deterministic complexity override after context resolution


def _maybe_escalate_complexity(
    classified_complexity: str,
    context_manifest: list[ContextManifestEntry],
) -> str:
    """
    Apply deterministic heuristics to potentially *upgrade* (never downgrade)
    the complexity rating based on what was actually fetched.
    """
    doc_count = sum(
        1
        for m in context_manifest
        if m.resource_type == 'document' and m.status == 'ok'
    )

    if doc_count >= _HIGH_DOC_COUNT_THRESHOLD and classified_complexity in (
        Complexity.LOW,
        Complexity.MEDIUM,
    ):
        logger.info(
            'Escalating complexity from %s to high (doc_count=%d)',
            classified_complexity,
            doc_count,
        )
        return Complexity.HIGH

    if (
        doc_count >= _MEDIUM_DOC_COUNT_THRESHOLD
        and classified_complexity == Complexity.LOW
    ):
        logger.info(
            'Escalating complexity from low to medium (doc_count=%d)',
            doc_count,
        )
        return Complexity.MEDIUM

    return classified_complexity


def run_task(task: TaskRequest) -> TaskResult:  # noqa: PLR0912, PLR0915
    """
    Full agent lifecycle:

      1. Receive task & load skill config
      2. Pull context documents via MCP
      2b. Build context manifest + escalate complexity
      3. Plan (with context manifest + optional re-plan feedback)
      3b. Validate plan before execution
      4. Execute the plan
      5. Self-evaluate the output
      6. If evaluation fails and revisions remain → re-plan (go to 3)
         Otherwise → validate schema & return
    """
    tracer = get_tracer(
        task_id=task.task_id,
        input_data={
            'agent_task_id': task.agent_task_id,
            'complexity': task.complexity,
            'input_context_keys': list(task.input_context.keys()),
        },
    )

    try:
        # ---- 1. Receive task & load skill ----------------------------------
        skill = _load_skill(task)

        # Apply skill minimum complexity floor
        if skill.min_complexity is not None:
            _complexity_order = {
                Complexity.LOW: 0,
                Complexity.MEDIUM: 1,
                Complexity.HIGH: 2,
            }
            current_rank = _complexity_order.get(Complexity(task.complexity), 0)
            floor_rank = _complexity_order.get(Complexity(skill.min_complexity), 0)
            if floor_rank > current_rank:
                logger.info(
                    'Task %s | raising complexity from %s to %s (skill minimum)',
                    task.task_id,
                    task.complexity,
                    skill.min_complexity,
                )
                task = task.model_copy(update={'complexity': skill.min_complexity})

        logger.info(
            'Task %s | complexity=%s | tools=%s',
            task.task_id,
            task.complexity,
            skill.allowed_tools,
        )

        # ---- 2. Pull context documents and tool catalog via MCP -------------
        with tracer.span('context-retrieval'):
            context_documents, context_manifest = context.fetch_context(task, tracer)
        logger.info(
            'Task %s | fetched %d context documents',
            task.task_id,
            len(context_documents),
        )

        # ---- 2b. Deterministic complexity override (item 4) ----------------
        if context_manifest:
            escalated = _maybe_escalate_complexity(task.complexity, context_manifest)
            if escalated != task.complexity:
                task = task.model_copy(update={'complexity': escalated})
                logger.info(
                    'Task %s | complexity escalated to %s',
                    task.task_id,
                    escalated,
                )

        # ---- 2b'. Compute dynamic LLM call budget (skill x complexity) -----
        multiplier = COMPLEXITY_BUDGET_MULTIPLIERS.get(task.complexity, 1.0)
        effective_calls = min(
            int(skill.max_llm_calls * multiplier),
            MAX_LLM_CALLS_CEILING,
        )
        call_budget = CallBudget(max_calls=effective_calls)
        logger.info(
            'Task %s | LLM call budget: %d (base=%d x %.1fx, cap=%d)',
            task.task_id,
            effective_calls,
            skill.max_llm_calls,
            multiplier,
            MAX_LLM_CALLS_CEILING,
        )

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

        # ---- 2c. Detect chunk retrieval tool via schema inspection -----------
        chunk_tool_info = mcp_client.detect_chunk_tool(mcp_tools) if mcp_tools else None
        if chunk_tool_info:
            logger.info(
                'Task %s | detected chunk tool: %s(param=%s)',
                task.task_id,
                chunk_tool_info[0],
                chunk_tool_info[1],
            )

        # ---- 2d. Detect async conversation tool pair (Items 1+2) ----------
        conv_tool_info = (
            mcp_client.detect_conversation_tools(mcp_tools) if mcp_tools else None
        )
        if conv_tool_info:
            logger.info(
                'Task %s | detected conversation tools: create=%s get=%s(param=%s)',
                task.task_id,
                conv_tool_info[0],
                conv_tool_info[1],
                conv_tool_info[2],
            )

        # ---- 3-6. Plan → Execute → Evaluate → (Re-plan or Finish) ---------
        prior_eval = None
        prior_output = None
        step_results: list[StepResult] = []
        final_output = None
        agent_plan = None
        budget_exceeded = False
        downloaded_files_ctx: list[dict] = []
        step_exec_summary: list[dict] = []
        evidence_ledger = EvidenceLedger()  # persists across attempts via mutation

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

        for attempt in range(1 + MAX_REVISIONS):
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
                    context_documents=context_documents,
                    context_manifest=context_manifest,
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
                )
            logger.info(
                'Task %s | %s | plan has %d steps',
                task.task_id,
                attempt_label,
                len(agent_plan.steps),
            )

            # ---- 3b. Validate plan before execution (item 5) ---------------
            plan_errors = plan_validator.validate_plan(
                agent_plan.steps,
                skill.allowed_tools,
                skill,
                tracer=tracer,
                call_budget=call_budget,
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

            # ---- 4. Execute ------------------------------------------------
            with tracer.span(f'execution-{attempt_label}') as exec_span:
                step_results, final_output, budget_exceeded = executor.execute(
                    agent_plan,
                    task,
                    skill,
                    tracer,
                    context_documents=context_documents,
                    mcp_tools=mcp_tools,
                    chunk_tool_info=chunk_tool_info,
                    conv_tool_info=conv_tool_info,
                    call_budget=call_budget,
                    parent_span=exec_span,
                    prior_attempt_output=prior_output,
                    evidence_ledger=evidence_ledger,
                    download_manifest=download_manifest,
                )
            if budget_exceeded:
                logger.warning(
                    'Task %s | %s | execution budget exceeded — returning partial result',
                    task.task_id,
                    attempt_label,
                )

            # ---- 5. Self-evaluate ------------------------------------------
            with tracer.span(f'evaluation-{attempt_label}') as eval_span:
                evaluation = evaluator.evaluate(
                    task,
                    skill,
                    final_output,
                    step_results,
                    tracer,
                    parent_span=eval_span,
                    call_budget=call_budget,
                    budget_exceeded=budget_exceeded,
                    evidence_ledger=evidence_ledger,
                )
            logger.info(
                'Task %s | %s | evaluation: passed=%s score=%d/10',
                task.task_id,
                attempt_label,
                evaluation.passed,
                evaluation.score,
            )

            # ---- 6. Decide: re-plan or finish ------------------------------
            if evaluation.passed:
                logger.info('Task %s | evaluation passed — finishing', task.task_id)
                break

            # ---------------------------------------------------------------
            # TODO (Item 5): Per-step failure context in re-plan feedback.
            #
            # When a re-plan triggers, pass the specific step number, the
            # tool that was called, the query that was used, and the
            # verbatim response (or lack thereof) — not just the overall
            # score and truncated output. The re-planner needs to know
            # "Step 4 searched for X and got nothing back" so it can
            # generate a meaningfully different approach rather than
            # rephrasing the same query.
            #
            # Implementation: build a structured list of per-step failure
            # detail dicts from step_results (step_number, tool, query,
            # raw_response) and attach it to the SelfEvaluation or pass
            # it directly to planner.plan() via a new kwarg like
            # `step_failure_details`. The planner prompt should include
            # these details verbatim so the LLM can reason about them.
            # ---------------------------------------------------------------
            if attempt < MAX_REVISIONS:
                logger.info(
                    'Task %s | evaluation failed — re-planning (issues: %s)',
                    task.task_id,
                    evaluation.issues,
                )

                # Dynamic complexity upgrade: if the evaluator recommends a
                # higher complexity, apply it before re-planning so model
                # routing uses a more capable model.
                if evaluation.recommended_complexity is not None:
                    complexity_order = {
                        Complexity.LOW: 0,
                        Complexity.MEDIUM: 1,
                        Complexity.HIGH: 2,
                    }
                    current_rank = complexity_order.get(Complexity(task.complexity), 0)
                    recommended_rank = complexity_order.get(
                        Complexity(evaluation.recommended_complexity), 0
                    )
                    if recommended_rank > current_rank:
                        logger.info(
                            'Task %s | upgrading complexity from %s to %s '
                            '(evaluator recommendation)',
                            task.task_id,
                            task.complexity,
                            evaluation.recommended_complexity,
                        )
                        task = task.model_copy(
                            update={'complexity': evaluation.recommended_complexity}
                        )

                # Build carry-forward context for re-plan (from manifest)
                downloaded_files_ctx = download_manifest.to_context_list()

                step_exec_summary = []
                for sr in step_results:
                    summary: dict = {
                        'step': sr.step_number,
                        'success': sr.success,
                        'had_useful_output': (
                            sr.output is not None and str(sr.output).strip() != ''
                        ),
                    }
                    if sr.error:
                        summary['error'] = sr.error
                    if sr.skipped_mcp:
                        summary['mcp_skipped'] = True
                    step_exec_summary.append(summary)

                prior_eval = evaluation
                prior_output = final_output
            else:
                logger.warning(
                    'Task %s | max revisions reached — proceeding with current output',
                    task.task_id,
                )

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
        tracer.finish(status=TaskStatus.COMPLETED, output=final_output)
        return result

    except validator.OutputValidationError as exc:
        logger.exception('Task %s validation failed', task.task_id)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.FAILED,
            error=f'Validation failed: {exc}',
        )
        tracer.finish(status=TaskStatus.FAILED)
        return result

    except Exception as exc:
        logger.exception('Task %s raised an unexpected error', task.task_id)
        result = TaskResult(
            task_id=task.task_id,
            status=TaskStatus.FAILED,
            error=str(exc),
        )
        tracer.finish(status=TaskStatus.FAILED)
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
        tracer.finish(status=TaskStatus.COMPLETED, output=final_output)
        return result
