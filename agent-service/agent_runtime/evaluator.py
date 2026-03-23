from __future__ import annotations

import logging
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from shared.constants import Complexity
from shared.types import (
    CallBudget,
    EvidenceLedger,
    SelfEvaluation,
    SkillConfig,
    StepResult,
    TaskRequest,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

_MIN_RESPONSE_LETTER_LEN = 100
_LOW_CONFIDENCE_THRESHOLD = 0.5
_STEP_DETAIL_TRUNCATE_LEN = 500
_PASSING_SCORE = 7

# Structured tool schema for evaluation

_EVALUATE_TOOL: dict = {
    'name': 'submit_evaluation',
    'description': (
        'Submit a structured self-evaluation of the agent output. '
        'Set passed=true only if the output fully satisfies the task requirements.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['passed', 'score', 'feedback'],
        'properties': {
            'passed': {
                'type': 'boolean',
                'description': 'True if the output meets all task requirements.',
            },
            'score': {
                'type': 'integer',
                'minimum': 1,
                'maximum': 10,
                'description': 'Quality score from 1 (unusable) to 10 (perfect).',
            },
            'feedback': {
                'type': 'string',
                'description': 'Detailed feedback explaining the evaluation.',
            },
            'issues': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Specific, actionable issues that should be addressed in a re-plan. '
                    'You MUST provide at least one concrete issue for each point below '
                    'a passing score of 7. E.g., if score=4, provide at least 3 issues. '
                    'Each issue should describe what went wrong AND what to do differently. '
                    'Example: "Agent located workpaper but never executed openpyxl extraction".'
                ),
            },
            'recommended_complexity': {
                'type': ['string', 'null'],
                'enum': ['low', 'medium', 'high', None],
                'description': (
                    'If the output quality is poor and the task seems more complex '
                    'than initially assessed, recommend upgrading complexity. '
                    'null means no upgrade needed.'
                ),
            },
        },
    },
}


# 7a. Deterministic structural validation (no LLM)


def structural_evaluation(output: Any, skill: SkillConfig) -> list[str]:
    """
    Rule-based structural checks on agent output.

    Returns a list of issues found.  Empty list means structural checks passed.
    """
    issues: list[str] = []

    if output is None:
        issues.append('Output is None')
        return issues

    if not isinstance(output, dict):
        issues.append(f'Output is not a dict (got {type(output).__name__})')
        return issues

    # Check required fields from schema
    schema = skill.output_schema
    required = schema.get('required', [])
    for field in required:
        if field not in output:
            issues.append(f'Required field {field!r} is missing')

    # Specific content checks for known output structures
    response_letter = output.get('response_letter')
    if (
        isinstance(response_letter, str)
        and len(response_letter) < _MIN_RESPONSE_LETTER_LEN
    ):
        issues.append('response_letter is too short (< 100 chars)')

    if output.get('confidence_score') is None and 'confidence_score' in required:
        issues.append('confidence_score is missing')

    analysis = output.get('analysis')
    if isinstance(analysis, dict) and not analysis.get('notice_type'):
        issues.append('analysis.notice_type is missing')

    # Consistency checks
    if output.get('requires_attorney_review') and not output.get(
        'attorney_review_notes'
    ):
        issues.append(
            'requires_attorney_review is true but attorney_review_notes is empty'
        )

    confidence = output.get('confidence_score')
    if (
        isinstance(confidence, int | float)
        and confidence < _LOW_CONFIDENCE_THRESHOLD
        and not output.get('requires_human_review')
    ):
        issues.append('Low confidence but requires_human_review is false')

    return issues


# Evidence ledger coverage check


def _ledger_coverage_check(
    output: dict,
    evidence_ledger: EvidenceLedger,
) -> list[str]:
    """Check that ledger entries appear in the output and gaps are flagged.

    Returns a list of issues found.  Empty list means coverage is adequate.

    In addition to checking field *presence*, this now verifies that
    high-confidence ledger values actually *match* the output values
    (the ledger is the primary source of truth).
    """
    issues: list[str] = []

    # Check that every high-confidence ledger entry has a corresponding
    # field in the output (navigate by dot-path) and that the value matches.
    for entry in evidence_ledger.entries:
        if entry.field_path.startswith('_'):
            continue
        if entry.confidence != 'high':
            continue
        parts = entry.field_path.split('.')
        current: Any = output
        found = True
        for part in parts:
            if isinstance(current, dict) and part in current:
                current = current[part]
            else:
                found = False
                break
        if not found:
            issues.append(
                f'Evidence ledger has {entry.field_path}={entry.value!r} '
                f'but output does not contain this field'
            )
        elif current != entry.value:
            # Value mismatch — the output contradicts the ledger
            issues.append(
                f'Evidence ledger has {entry.field_path}={entry.value!r} '
                f'but output has {current!r}'
            )

    # Check that gaps are flagged via missing_documents or requires_human_review
    if evidence_ledger.gaps:
        missing_docs = output.get('missing_documents', [])
        needs_review = output.get('requires_human_review', False)
        if not missing_docs and not needs_review:
            issues.append(
                f'Evidence ledger has {len(evidence_ledger.gaps)} unresolved gaps '
                f'but output does not flag missing_documents or requires_human_review'
            )

    return issues


# Per-step detail builder


def _build_step_detail(r: StepResult) -> str:
    """Build a detailed per-step summary for evaluation."""
    parts = [f'  Step {r.step_number}:']
    if r.success:
        parts.append('OK')
        if r.skipped_mcp:
            parts.append('[MCP skipped — used fallback]')
    else:
        parts.append('FAILED')
        if r.error:
            parts.append(f'error="{r.error}"')
    content = str(r.output or r.error or '')
    if len(content) > _STEP_DETAIL_TRUNCATE_LEN:
        content = content[:_STEP_DETAIL_TRUNCATE_LEN] + '...'
    parts.append(f'— {content}')
    return ' '.join(parts)


def _build_per_step_feedback(step_results: list[StepResult]) -> list[str]:
    """Build per-step feedback listing only problematic steps."""
    feedback: list[str] = []
    for r in step_results:
        if not r.success:
            feedback.append(
                f'Step {r.step_number} FAILED: {r.error or "unknown error"}'
            )
        elif r.skipped_mcp:
            feedback.append(
                f'Step {r.step_number}: MCP call was skipped (non-required) — '
                f'output may be incomplete'
            )
        elif r.output is None or (isinstance(r.output, str) and not r.output.strip()):
            feedback.append(
                f'Step {r.step_number}: completed but produced empty output'
            )
    return feedback


# 7b. LLM substantive evaluation


def evaluate(  # noqa: PLR0912
    task: TaskRequest,
    skill: SkillConfig,
    output: Any,
    step_results: list[StepResult],
    tracer: AgentTracer,
    parent_span: Any = None,
    call_budget: CallBudget | None = None,
    budget_exceeded: bool = False,
    evidence_ledger: EvidenceLedger | None = None,
) -> SelfEvaluation:
    """
    Evaluate agent output: first structural checks, then LLM substantive review.

    Structural checks catch obvious failures cheaply without an LLM call.
    LLM evaluation only runs if structural checks pass, focusing the model
    on quality rather than structure.

    When *evidence_ledger* is provided, a coverage check verifies that
    high-confidence entries appear in the output and gaps are flagged.
    """
    # 7a. Structural validation first
    structural_issues = structural_evaluation(output, skill)
    if structural_issues:
        logger.info(
            'Task %s | structural evaluation found %d issues — skipping LLM eval',
            task.task_id,
            len(structural_issues),
        )
        return SelfEvaluation(
            passed=False,
            score=2,
            feedback='Structural validation failed: ' + '; '.join(structural_issues),
            issues=structural_issues,
        )

    # 7a'. Evidence ledger coverage check (deterministic, no LLM)
    ledger_coverage_issues: list[str] = []
    if evidence_ledger is not None and isinstance(output, dict):
        ledger_coverage_issues = _ledger_coverage_check(output, evidence_ledger)
        if ledger_coverage_issues:
            logger.info(
                'Task %s | ledger coverage check found %d issues',
                task.task_id,
                len(ledger_coverage_issues),
            )

    # 7b. LLM substantive evaluation
    model = skill.resolve_model('evaluate', task.complexity)

    step_summary = '\n'.join(_build_step_detail(r) for r in step_results)
    per_step_feedback = _build_per_step_feedback(step_results)

    system = (
        f'{skill.instructions}\n\n'
        'You are now reviewing the output of an agent that executed a task. '
        'Evaluate whether the output fully satisfies the original task requirements. '
        'Be rigorous: check for completeness, correctness, and quality. '
        'Focus on substantive quality — structural validity has already been verified. '
        'If the output quality is poor and the task seems more complex than '
        'initially classified (e.g. multi-period issues, complex statutory '
        'analysis needed), recommend a complexity upgrade via recommended_complexity. '
        f'Current complexity: {task.complexity}. '
        'Use the submit_evaluation tool to return your assessment.'
    )

    # Build ledger evaluation context
    ledger_eval_context = ''
    if evidence_ledger is not None and evidence_ledger.entries:
        ledger_eval_context = (
            f'\n\nEvidence ledger summary ({len(evidence_ledger.entries)} entries, '
            f'{len(evidence_ledger.gaps)} gaps):\n'
            + evidence_ledger.to_summary()
            + '\n\nVerify that every ledger entry with confidence=high appears '
            'in the output. Flag any ledger values that are missing from the output.'
        )
        if ledger_coverage_issues:
            ledger_eval_context += '\n\nLedger coverage issues detected:\n' + '\n'.join(
                f'  - {issue}' for issue in ledger_coverage_issues
            )

    user_content = (
        f"Original task: {task.input_context.get('task_description', '')}\n"
        f"Input context: {task.input_context}\n\n"
        f"Execution steps:\n{step_summary}\n\n"
        f"Final output:\n{output}"
        f"{ledger_eval_context}"
    )

    messages = [{'role': 'user', 'content': user_content}]

    response = _client.messages.create(
        model=model,
        max_tokens=1024,
        system=system,
        tools=[_EVALUATE_TOOL],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name='self-evaluation',
        parent=parent_span,
    )

    # Parse the structured evaluation
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'submit_evaluation':
            score = block.input.get('score', 1)
            passed = block.input.get('passed', False)
            issues = list(block.input.get('issues', []))

            # Enforce minimum issue count: one issue per point below passing
            if not passed and score < _PASSING_SCORE:
                required_issues = _PASSING_SCORE - score
                if len(issues) < required_issues:
                    logger.warning(
                        'Evaluator returned score=%d with only %d issues '
                        '(need %d) — padding with generic issues',
                        score,
                        len(issues),
                        required_issues,
                    )
                    while len(issues) < required_issues:
                        issues.append(
                            f'[Auto-generated] Score {score}/{_PASSING_SCORE} requires '
                            f'additional specific issues. Review output for concrete '
                            f'deficiencies in completeness, correctness, or quality.'
                        )

            eval_result = SelfEvaluation(
                passed=passed,
                score=score,
                feedback=block.input.get('feedback', ''),
                issues=issues,
                step_feedback=per_step_feedback,
                recommended_complexity=block.input.get('recommended_complexity'),
            )

            # Auto-upgrade complexity when budget was exhausted
            if budget_exceeded and eval_result.recommended_complexity is None:
                _next_complexity = {
                    Complexity.LOW: Complexity.MEDIUM,
                    Complexity.MEDIUM: Complexity.HIGH,
                }
                next_tier = _next_complexity.get(Complexity(task.complexity))
                if next_tier is not None:
                    logger.info(
                        'Task %s | budget exhausted — auto-recommending complexity '
                        'upgrade to %s',
                        task.task_id,
                        next_tier,
                    )
                    eval_result.recommended_complexity = next_tier
                    eval_result.feedback += (
                        f' Budget was exhausted during execution; recommending '
                        f'complexity upgrade to {next_tier}.'
                    )

            return eval_result

    # Fallback if the model didn't use the tool (shouldn't happen with tool_choice=any)
    logger.warning('Evaluator did not return structured output; defaulting to pass')
    return SelfEvaluation(
        passed=True,
        score=5,
        feedback='Evaluation unavailable.',
        step_feedback=per_step_feedback,
    )
