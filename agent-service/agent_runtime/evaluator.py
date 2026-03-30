"""Metrics-based output evaluation.

Evaluates the agent's final output against the pre-computed
``EvaluationMetrics`` rubric.  Evaluation happens only at the end
of an agent run (not per-step).

Rules can be bypassed if the agent output includes reasoning in the
``rule_bypass_reasoning`` field — the evaluator LLM has discretion
to accept or reject that reasoning.

Skill gap detection: when output quality is low, the evaluator
identifies missing capabilities that may have caused the issue.
"""

from __future__ import annotations

import logging
import re
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.prompt_loader import load_prompt
from shared.types import (
    CallBudget,
    EvaluationMetrics,
    EvidenceLedger,
    RuleResult,
    SelfEvaluation,
    SkillConfig,
    StepResult,
    TaskRequest,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

_STEP_DETAIL_TRUNCATE_LEN = 500

# Placeholder detection for deterministic quality check.
#
# Two-pattern approach:
#   1. Keyword allowlist (case-insensitive) — original set plus common
#      abbreviations (TBD, TBC, TODO, PENDING, UNKNOWN, OMITTED) that the
#      old pattern missed.
#   2. All-caps catch-all — matches bracket content that is entirely
#      uppercase letters/spaces (e.g. [SEE ATTACHED], [CLIENT TO CONFIRM],
#      [TO BE DETERMINED]).  Does NOT use IGNORECASE so lowercase prose
#      like [see the attached schedule] is not a false positive.
_PLACEHOLDER_PATTERN = re.compile(
    r'\[(?:INSERT|PLACEHOLDER|YOUR|FIRM|DATE|AMOUNT|NAME|ENTITY|ADDRESS'
    r'|EIN|SSN|TIN|NUMBER|TBD|TBC|TODO|PENDING|UNKNOWN|OMITTED)'
    r'[^\]]*\]',
    re.IGNORECASE,
)
_ALLCAPS_PLACEHOLDER_PATTERN = re.compile(r'\[[A-Z][A-Z\s]{1,}\]')


def _scan_for_placeholders(obj: Any, path: str = '') -> list[tuple[str, str]]:
    """Recursively scan output for bracket-enclosed placeholder strings.

    Returns a list of ``(field_path, placeholder_text)`` tuples.
    """
    found: list[tuple[str, str]] = []
    if isinstance(obj, str):
        for match in _PLACEHOLDER_PATTERN.finditer(obj):
            found.append((path, match.group()))
        for match in _ALLCAPS_PLACEHOLDER_PATTERN.finditer(obj):
            # Deduplicate — keyword pattern may have already caught this
            hit = (path, match.group())
            if hit not in found:
                found.append(hit)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            found.extend(_scan_for_placeholders(v, f'{path}.{k}' if path else k))
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            found.extend(_scan_for_placeholders(item, f'{path}[{i}]'))
    return found


# Structured tool schema for metrics-based evaluation

_EVALUATE_TOOL: dict = {
    'name': 'submit_evaluation',
    'description': (
        'Submit a structured evaluation of the agent output against the '
        'evaluation rubric. Evaluate each rule individually, then provide '
        'an overall pass/fail and score.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['passed', 'score', 'feedback', 'rule_results'],
        'properties': {
            'passed': {
                'type': 'boolean',
                'description': (
                    'True if the output meets all required rules (or has '
                    'acceptable reasoning for any bypassed rules).'
                ),
            },
            'score': {
                'type': 'integer',
                'minimum': 1,
                'maximum': 10,
                'description': 'Quality score from 1 (unusable) to 10 (perfect).',
            },
            'feedback': {
                'type': 'string',
                'description': 'Detailed feedback explaining the overall evaluation.',
            },
            'rule_results': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['rule_id', 'passed', 'reasoning'],
                    'properties': {
                        'rule_id': {
                            'type': 'string',
                            'description': 'The rule ID being evaluated.',
                        },
                        'passed': {
                            'type': 'boolean',
                            'description': 'Whether the output satisfies this rule.',
                        },
                        'reasoning': {
                            'type': 'string',
                            'description': 'Why this rule passed or failed.',
                        },
                        'agent_bypass_accepted': {
                            'type': 'boolean',
                            'description': (
                                'True if the rule technically failed but the agent '
                                'provided acceptable reasoning in its '
                                'rule_bypass_reasoning field. Only set to true if '
                                "the agent's reasoning is sound and justified."
                            ),
                        },
                    },
                },
                'description': (
                    'One result per rule in the rubric. Every rule must have '
                    'a corresponding result.'
                ),
            },
            'issues': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Specific, actionable issues for re-planning. Provide at '
                    'least one concrete issue for each failed required rule.'
                ),
            },
            'skill_gaps': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['gap_description', 'impact'],
                    'properties': {
                        'gap_description': {
                            'type': 'string',
                            'description': (
                                'Description of the missing capability or skill. '
                                'E.g. "No tool available to parse PDF tables", '
                                '"Cannot perform multi-year tax calculations".'
                            ),
                        },
                        'impact': {
                            'type': 'string',
                            'enum': ['high', 'medium', 'low'],
                            'description': (
                                'How much this gap affected the output quality. '
                                'high = directly caused a rule failure, '
                                'medium = degraded quality but not fatal, '
                                'low = minor limitation.'
                            ),
                        },
                        'affected_rules': {
                            'type': 'array',
                            'items': {'type': 'string'},
                            'description': (
                                'Rule IDs that were affected by this skill gap.'
                            ),
                        },
                        'suggested_capability': {
                            'type': 'string',
                            'description': (
                                'What capability or tool would address this gap. '
                                'E.g. "Structured PDF table extraction tool", '
                                '"Multi-period tax computation engine".'
                            ),
                        },
                    },
                },
                'description': (
                    'Identify missing skills, tools, or capabilities that '
                    'prevented the agent from producing higher-quality output. '
                    'Only include when the score is below 7 or rules failed '
                    'due to capability limitations rather than execution errors.'
                ),
            },
        },
    },
}


# 7a. Deterministic structural validation (no LLM)


def structural_evaluation(output: Any, skill: SkillConfig) -> list[str]:
    """
    Rule-based structural checks on agent output.

    Only checks generic structural properties — required fields from the
    dynamically generated output schema. No task-type-specific logic.

    Returns a list of issues found.  Empty list means structural checks passed.
    """
    issues: list[str] = []

    if output is None:
        issues.append('Output is None')
        return issues

    if not isinstance(output, dict):
        issues.append(f'Output is not a dict (got {type(output).__name__})')
        return issues

    # Check required fields from schema (dynamically generated)
    schema = skill.output_schema
    if not schema:
        return issues  # no schema — skip structural checks

    required = schema.get('required', [])
    for field in required:
        if field not in output:
            issues.append(f'Required field {field!r} is missing')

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

    # Check that gaps are acknowledged somewhere in the output
    if evidence_ledger.gaps:
        # Look for any indication that the output acknowledges unresolved gaps
        # (e.g. requires_human_review, missing_documents, or any gap-related field)
        output_str = str(output).lower()
        has_review_flag = output.get('requires_human_review', False)
        has_gap_acknowledgement = (
            has_review_flag
            or bool(output.get('missing_documents'))
            or bool(output.get('missing_data'))
            or bool(output.get('limitations'))
            or bool(output.get('gaps'))
            or 'missing' in output_str
            or 'unavailable' in output_str
            or 'not found' in output_str
        )
        if not has_gap_acknowledgement:
            issues.append(
                f'Evidence ledger has {len(evidence_ledger.gaps)} unresolved gaps '
                f'but output does not acknowledge missing information or flag for review'
            )

    # Placeholder detection: flag placeholders that the ledger could fill
    placeholders = _scan_for_placeholders(output)
    if placeholders and evidence_ledger.entries:
        gap_fields = evidence_ledger.gap_fields()
        for ph_path, ph_text in placeholders:
            # Skip placeholders for fields that are genuinely missing (recorded gaps)
            ph_prefix = ph_path.split('.')[0] if '.' in ph_path else ph_path
            if any(ph_prefix in gf for gf in gap_fields):
                continue
            # Check if any ledger entry is related to this placeholder's location
            related = [
                e
                for e in evidence_ledger.entries
                if e.field_path.startswith(ph_prefix) or ph_prefix in e.field_path
            ]
            if related:
                issues.append(
                    f'Output contains placeholder {ph_text!r} at {ph_path!r} '
                    f'but evidence ledger has {len(related)} entries for related '
                    f'fields (e.g., {related[0].field_path}={related[0].value!r})'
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


# Extract agent bypass reasoning from output


def _extract_bypass_reasoning(output: Any) -> dict[str, str]:
    """Extract the rule_bypass_reasoning field from the agent output.

    Returns a dict mapping rule IDs to reasoning strings.
    Returns empty dict if not present or not a valid dict.
    """
    if not isinstance(output, dict):
        return {}
    raw = output.get('rule_bypass_reasoning')
    if not isinstance(raw, dict):
        return {}
    # Validate: keys should be strings, values should be strings
    return {str(k): str(v) for k, v in raw.items() if isinstance(k, str) and v}


# Metrics-based evaluation


def evaluate(  # noqa: PLR0915
    task: TaskRequest,
    skill: SkillConfig,
    output: Any,
    step_results: list[StepResult],
    tracer: AgentTracer,
    parent_span: Any = None,
    call_budget: CallBudget | None = None,
    _budget_exceeded: bool = False,
    evidence_ledger: EvidenceLedger | None = None,
    evaluation_metrics: EvaluationMetrics | None = None,
    passing_score: int | None = None,
) -> SelfEvaluation:
    """Evaluate agent output against the pre-computed evaluation metrics.

    Flow:
    1. Deterministic structural checks (no LLM).
    2. Evidence ledger coverage check (no LLM).
    3. Extract agent's ``rule_bypass_reasoning`` from output.
    4. LLM evaluation against the metrics rubric — each rule is evaluated
       individually, and bypass reasoning is presented for the LLM to judge.
    5. Skill gap detection when output quality is low.

    Parameters
    ----------
    evaluation_metrics:
        The pre-computed rubric from ``metrics_generator.generate_metrics()``.
        If None, falls back to a generic evaluation prompt.
    """
    effective_passing_score = passing_score

    # Hard fail on empty/None output — infrastructure problem, not content.
    if output is None or output in ('', {}, []):
        logger.warning(
            'Task %s | evaluator received empty output — hard fail',
            task.task_id,
        )
        return SelfEvaluation(
            passed=False,
            score=0,
            feedback=(
                'OUTPUT_CAPTURE_FAILURE: No output was produced by the executor. '
                'The agent either failed to generate output, or all output capture '
                'mechanisms (direct JSON, submit tool args, scratch pad, workspace '
                'file, evidence synthesis) failed. This is an infrastructure or '
                'agent-behavior problem, not a content quality issue. Re-planning '
                'with the same approach is unlikely to help.'
            ),
            issues=[
                'OUTPUT_CAPTURE_FAILURE: No output was captured from the execution. '
                'Check: (1) Was the submit tool available and functional? '
                '(2) Did the agent attempt to produce structured output? '
                '(3) Were there circuit breaker or budget issues?'
            ],
            reason_code='no_output_captured',
        )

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

    # 7a''. Extract agent bypass reasoning from output
    bypass_reasoning = _extract_bypass_reasoning(output)
    if bypass_reasoning:
        logger.info(
            'Task %s | agent provided bypass reasoning for rules: %s',
            task.task_id,
            list(bypass_reasoning.keys()),
        )

    # 7b. LLM evaluation against metrics rubric
    model = skill.resolve_model('evaluate')

    step_summary = '\n'.join(_build_step_detail(r) for r in step_results)

    # Build the rubric block
    rubric_block = ''
    if evaluation_metrics is not None:
        rubric_block = (
            '\n\n--- EVALUATION RUBRIC ---\n'
            + evaluation_metrics.to_prompt()
            + '\n--- END RUBRIC ---\n\n'
            'Evaluate the output against EVERY rule in the rubric above. '
            'For each rule, determine if it passes or fails.'
        )
    else:
        rubric_block = (
            '\n\nNo pre-computed rubric available. Evaluate the output for '
            'completeness, correctness, and quality against the original task.'
        )

    # Build explicit bypass reasoning block for the evaluator
    bypass_block = ''
    if bypass_reasoning:
        bypass_lines = ['\n\n--- AGENT BYPASS REASONING ---']
        bypass_lines.append(
            'The agent has explicitly flagged these rules as intentionally '
            'bypassed and provided justification. You MUST evaluate each '
            'justification on its merits:'
        )
        for rule_id, reasoning in bypass_reasoning.items():
            bypass_lines.append(f'\n  [{rule_id}]: {reasoning}')
        bypass_lines.append(
            '\n--- END BYPASS REASONING ---\n\n'
            'For each bypassed rule above:\n'
            '- If the reasoning is sound and the bypass is genuinely justified '
            '(e.g. the rule is not applicable to this task), set '
            'agent_bypass_accepted=true and passed=false.\n'
            '- If the reasoning is weak, incorrect, or the rule clearly '
            'should have been satisfied, set agent_bypass_accepted=false '
            'and passed=false.'
        )
        bypass_block = '\n'.join(bypass_lines)

    system = load_prompt('evaluator')

    # Build ledger evaluation context
    ledger_eval_context = ''
    if evidence_ledger is not None and evidence_ledger.entries:
        ledger_eval_context = (
            f'\n\nEvidence ledger summary ({len(evidence_ledger.entries)} entries, '
            f'{len(evidence_ledger.gaps)} gaps):\n' + evidence_ledger.to_summary()
        )
        if ledger_coverage_issues:
            ledger_eval_context += '\n\nLedger coverage issues detected:\n' + '\n'.join(
                f'  - {issue}' for issue in ledger_coverage_issues
            )

    user_content = (
        f'Original task: {task.input_context.get("task_description", "")}\n'
        f'Input context: {task.input_context}\n\n'
        f'Execution steps:\n{step_summary}\n\n'
        f'Final output:\n{output}'
        f'{rubric_block}'
        f'{bypass_block}'
        f'{ledger_eval_context}'
    )

    messages = [{'role': 'user', 'content': user_content}]

    response = _client.messages.create(
        model=model,
        max_tokens=4096,
        system=[
            {'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}
        ],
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
        name='metrics-evaluation',
        parent=parent_span,
        usage=response.usage,
    )

    # Parse the structured evaluation
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'submit_evaluation':
            data = block.input
            score = data.get('score', 1)
            passed = data.get('passed', False)
            issues = list(data.get('issues', []))

            # Parse per-rule results
            rule_results: list[RuleResult] = []
            for rr in data.get('rule_results', []):
                rule_results.append(
                    RuleResult(
                        rule_id=rr.get('rule_id', ''),
                        passed=rr.get('passed', False),
                        reasoning=rr.get('reasoning', ''),
                        agent_bypass_accepted=rr.get('agent_bypass_accepted', False),
                    )
                )

            # Parse skill gaps
            skill_gaps: list[dict] = list(data.get('skill_gaps', []))

            # Enforce minimum issue count: one issue per point below passing
            if not passed and score < effective_passing_score:
                required_issues = effective_passing_score - score
                if len(issues) < required_issues:
                    # Auto-generate issues from failed rules
                    for rr in rule_results:
                        if not rr.passed and not rr.agent_bypass_accepted:
                            issues.append(f'[{rr.rule_id}] {rr.reasoning}')
                    while len(issues) < required_issues:
                        issues.append(
                            f'[Auto-generated] Score {score}/{effective_passing_score} requires '
                            f'additional specific issues. Review output for concrete '
                            f'deficiencies in completeness, correctness, or quality.'
                        )

            eval_result = SelfEvaluation(
                passed=passed,
                score=score,
                feedback=data.get('feedback', ''),
                issues=issues,
                rule_results=rule_results,
                skill_gaps=skill_gaps,
            )

            # Log per-rule results
            failed_rules = [
                rr
                for rr in rule_results
                if not rr.passed and not rr.agent_bypass_accepted
            ]
            bypassed_rules = [rr for rr in rule_results if rr.agent_bypass_accepted]
            if failed_rules:
                logger.info(
                    'Task %s | %d rules failed: %s',
                    task.task_id,
                    len(failed_rules),
                    [rr.rule_id for rr in failed_rules],
                )
            if bypassed_rules:
                logger.info(
                    'Task %s | %d rules bypassed with accepted reasoning: %s',
                    task.task_id,
                    len(bypassed_rules),
                    [rr.rule_id for rr in bypassed_rules],
                )
            if skill_gaps:
                logger.info(
                    'Task %s | %d skill gaps detected: %s',
                    task.task_id,
                    len(skill_gaps),
                    [g.get('gap_description', '')[:60] for g in skill_gaps],
                )

            # Attach parsed evaluation to the parent span for Langfuse tracing
            tracer.update_span(
                parent_span,
                output=eval_result.model_dump(mode='json'),
            )

            return eval_result

    # Fallback if the model didn't use the tool (shouldn't happen with tool_choice=any)
    logger.warning('Evaluator did not return structured output; defaulting to pass')
    fallback = SelfEvaluation(
        passed=True,
        score=5,
        feedback='Evaluation unavailable.',
    )
    tracer.update_span(
        parent_span,
        output=fallback.model_dump(mode='json'),
    )
    return fallback
