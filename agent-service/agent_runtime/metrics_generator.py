"""Pre-planning evaluation metrics generator.

Analyses the task prompt and input context to produce a structured
``EvaluationMetrics`` rubric *before* the planning phase begins.  The
rubric is then used by the evaluator at the end of execution to score
the agent's final output.
"""

from __future__ import annotations

import logging
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.prompt_loader import load_prompt
from shared.types import (
    CallBudget,
    EvaluationMetrics,
    EvaluationRule,
    EvidenceLedger,
    SkillConfig,
    SkillFrontmatter,
    TaskRequest,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

# ---------------------------------------------------------------------------
# General quality mandates — always appended to the task-specific rules
# ---------------------------------------------------------------------------

_GENERAL_RULES: list[EvaluationRule] = [
    EvaluationRule(
        rule_id='G1',
        category='general',
        description='All factual claims and data points must be cited with their source document or reference.',
        check_instruction=(
            'Verify that every factual statement, number, or data point in the output '
            'includes a citation or source attribution. Flag any uncited claims.'
        ),
        severity='required',
    ),
    EvaluationRule(
        rule_id='G2',
        category='general',
        description='The output must conform to the expected output structure with all required fields populated.',
        check_instruction=(
            'Check that the output matches the expected structure defined in the rubric. '
            'All required fields must be present and non-empty.'
        ),
        severity='required',
    ),
    EvaluationRule(
        rule_id='G3',
        category='general',
        description='The output must be internally consistent — no contradictions between fields.',
        check_instruction=(
            'Check that all output fields are logically consistent with each other. '
            'Flag any contradictions between values, flags, or narrative sections.'
        ),
        severity='required',
    ),
    EvaluationRule(
        rule_id='G4',
        category='general',
        description=(
            'Output must not contain unresolved placeholders when the evidence '
            'ledger contains data that could fill those fields. Placeholders like '
            '[INSERT], [placeholder], [PLACEHOLDER], [Firm Name], [YOUR NAME], '
            '[DATE], [AMOUNT], or similar bracket-enclosed tokens indicate the '
            'agent failed to incorporate its own research findings.'
        ),
        check_instruction=(
            'Scan the output for bracket-enclosed placeholder patterns '
            '(e.g., [INSERT...], [placeholder], [Firm Name], [YOUR...], '
            '[AMOUNT], [DATE]). For each placeholder found, check the evidence '
            'ledger summary to determine if data exists that could fill that '
            'placeholder. If the ledger has relevant data that the output '
            'ignores, this rule FAILS. Placeholders that correspond to '
            'genuinely missing data (recorded as gaps in the ledger) are '
            'acceptable and should NOT cause failure — only placeholders for '
            'data that IS available but was not incorporated.'
        ),
        severity='required',
    ),
    EvaluationRule(
        rule_id='G5',
        category='general',
        description=(
            "Output must incorporate substantive findings from the agent's own "
            'research. If the evidence ledger contains specific dollar amounts, '
            'entity names, statutory citations, or calculation components that '
            'are relevant to the task, the final output must use them. An output '
            'that ignores its own research findings is lower quality.'
        ),
        check_instruction=(
            'Compare the evidence ledger entries against the final output. '
            'If the ledger contains high-confidence entries with dollar amounts, '
            'entity names, or statutory citations that are directly relevant to '
            'the task, verify they appear in the appropriate output fields. '
            'An output that contains generic or placeholder text for fields '
            'where the ledger has specific values should FAIL this rule. '
            'Exception: if the output explicitly acknowledges the data but '
            'chooses not to use it (with reasoning in rule_bypass_reasoning), '
            'evaluate the bypass reasoning on its merits.'
        ),
        severity='required',
    ),
    EvaluationRule(
        rule_id='G6',
        category='general',
        description=(
            'When the task involves dollar amounts, calculations, or numerical '
            'analysis, the output must contain specific numbers with explanations '
            'of what they represent and how they were derived — not just narrative '
            'summaries that reference amounts in the abstract. Phrases like '
            '"legitimate business expenses", "various adjustments", or '
            '"as detailed in the attached schedule" without showing the actual '
            'figures are insufficient. The output must show the work: specific '
            'dollar amounts, their components, and the source documents they '
            'came from. This rule applies regardless of whether the evidence '
            'ledger was populated.'
        ),
        check_instruction=(
            'Examine the task description for any mention of dollar amounts, '
            'calculations, tax figures, financial data, or numerical analysis. '
            'If the task involves numbers, check the output for ALL of:\n'
            '  (a) Specific dollar amounts (not vague references like "the amount")\n'
            '  (b) Component breakdowns where applicable (what makes up a total)\n'
            '  (c) Source attribution for each figure (which document, schedule, '
            'or line item it came from)\n'
            '  (d) Explanatory context (what each number represents — e.g. '
            '"Section 78 Gross-up: $56,467,018" not just "$56,467,018")\n\n'
            'FAIL this rule if the output:\n'
            '  - Describes a dollar amount from the task without breaking it down\n'
            '  - Uses filler phrases like "legitimate business expenses" or '
            '"state-specific adjustments" instead of naming the actual components\n'
            '  - Claims to enclose or attach a schedule without producing it\n'
            "  - Restates the task's numbers without adding analytical depth\n\n"
            'This rule does NOT apply to tasks that are purely qualitative '
            '(no numbers in the task description). For such tasks, mark as PASS.'
        ),
        severity='required',
    ),
]

# ---------------------------------------------------------------------------
# Structured tool for metrics generation
# ---------------------------------------------------------------------------

_GENERATE_METRICS_TOOL: dict = {
    'name': 'submit_evaluation_metrics',
    'description': (
        'Submit the structured evaluation metrics that define what a correct '
        'output looks like for this task. Include task-specific rules derived '
        'from the prompt and input context, AND define the expected output schema.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['task_summary', 'rules', 'expected_output_schema'],
        'properties': {
            'task_summary': {
                'type': 'string',
                'description': (
                    'One-sentence description of what a fully correct output '
                    'looks like for this specific task.'
                ),
            },
            'expected_output_schema': {
                'type': 'object',
                'description': (
                    'A JSON Schema (draft-07) defining the expected output structure '
                    'for this task. Must include "type": "object", "required" (list of '
                    'required field names), and "properties" (field definitions). '
                    'Design the schema to fit the specific task — e.g. a research task '
                    'might need summary/findings/sources fields, a data analysis task '
                    'might need results/methodology/charts fields, etc. '
                    'Always include a "confidence_score" (number 0-1) and '
                    '"requires_human_review" (boolean) field.'
                ),
            },
            'rules': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['rule_id', 'description', 'check_instruction'],
                    'properties': {
                        'rule_id': {
                            'type': 'string',
                            'description': 'Short ID like "T1", "T2", etc.',
                        },
                        'description': {
                            'type': 'string',
                            'description': 'What this rule checks.',
                        },
                        'check_instruction': {
                            'type': 'string',
                            'description': 'How the evaluator should verify this rule.',
                        },
                        'severity': {
                            'type': 'string',
                            'enum': ['required', 'advisory'],
                            'description': 'Defaults to "required".',
                        },
                    },
                },
                'description': (
                    'Task-specific evaluation rules. Generate 3-8 rules that '
                    'capture the key success criteria for this particular task.'
                ),
            },
        },
    },
}


def generate_metrics(
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    parent_span: Any = None,
    call_budget: CallBudget | None = None,
    skill_frontmatter: SkillFrontmatter | None = None,
    evidence_ledger: EvidenceLedger | None = None,
    agent_output: Any = None,
) -> EvaluationMetrics:
    """Generate evaluation metrics and expected output schema.

    When *evidence_ledger* and *agent_output* are provided (post-execution
    call), the LLM receives richer context that accounts for what the agent
    actually found in the documents, producing more grounded evaluation rules.

    Makes a single LLM call to produce:
    1. Task-specific evaluation rules
    2. An expected output JSON Schema tailored to this task type

    General quality mandates (citations, schema conformance, etc.) are
    appended deterministically — the LLM only needs to produce the
    task-specific portion.
    """
    model = skill.resolve_model('evaluate')

    system = load_prompt('metrics_generator')

    task_description = task.input_context.get('task_description', '')
    context_parts = [
        f'Task description: {task_description}',
        f'Input context keys: {list(task.input_context.keys())}',
    ]

    if evidence_ledger is not None and evidence_ledger.entries:
        context_parts.append(
            '\n## Evidence collected during execution\n'
            + evidence_ledger.to_compact_summary()
        )

    if agent_output is not None:
        output_str = str(agent_output)[:4000]
        context_parts.append(f'\n## Agent output (for schema inference)\n{output_str}')

    user_content = (
        '\n\n'.join(context_parts)
        + '\n\nAnalyse this task. Define the expected output JSON schema AND '
        'the task-specific evaluation rules.'
    )

    messages = [{'role': 'user', 'content': user_content}]

    response = _client.messages.create(
        model=model,
        max_tokens=2048,
        system=[
            {'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}
        ],
        tools=[_GENERATE_METRICS_TOOL],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name='generate-evaluation-metrics',
        parent=parent_span,
        usage=response.usage,
    )

    # Parse the structured response
    task_rules: list[EvaluationRule] = []
    task_summary = 'Output must satisfy all task requirements.'
    expected_output_schema: dict = {}

    for block in response.content:
        if block.type == 'tool_use' and block.name == 'submit_evaluation_metrics':
            data = block.input
            task_summary = data.get('task_summary', task_summary)
            expected_output_schema = data.get('expected_output_schema', {})
            for rule_data in data.get('rules', []):
                task_rules.append(
                    EvaluationRule(
                        rule_id=rule_data.get('rule_id', f'T{len(task_rules) + 1}'),
                        category='task_specific',
                        description=rule_data.get('description', ''),
                        check_instruction=rule_data.get('check_instruction', ''),
                        severity=rule_data.get('severity', 'required'),
                    )
                )
            break

    if not task_rules:
        logger.warning(
            'Task %s | metrics generator produced no task-specific rules — '
            'falling back to general rules only',
            task.task_id,
        )

    if not expected_output_schema:
        logger.warning(
            'Task %s | metrics generator produced no output schema — '
            'structural validation will be limited',
            task.task_id,
        )

    # Filter general rules based on skill config exclusions
    excluded_ids: set[str] = set()
    if skill_frontmatter is not None:
        excluded_ids = set(skill_frontmatter.evaluation.exclude_base_rules)

    general_rules = [r for r in _GENERAL_RULES if r.rule_id not in excluded_ids]

    # Append skill-specific additional rules from config
    extra_rules: list[EvaluationRule] = []
    if skill_frontmatter is not None:
        for rule_dict in skill_frontmatter.evaluation.additional_rules:
            extra_rules.append(
                EvaluationRule(
                    rule_id=rule_dict.get('rule_id', f'S{len(extra_rules) + 1}'),
                    category='task_specific',
                    description=rule_dict.get('description', ''),
                    check_instruction=rule_dict.get('check_instruction', ''),
                    severity=rule_dict.get('severity', 'required'),
                )
            )

    all_rules = task_rules + extra_rules + general_rules

    # Apply output schema exclusions (but never exclude requires_human_review)
    if skill_frontmatter is not None and skill_frontmatter.output_schema.exclude_base:
        safe_exclusions = [
            f
            for f in skill_frontmatter.output_schema.exclude_base
            if f != 'requires_human_review'
        ]
        if safe_exclusions and expected_output_schema:
            props = expected_output_schema.get('properties', {})
            required = expected_output_schema.get('required', [])
            for field_name in safe_exclusions:
                props.pop(field_name, None)
                if field_name in required:
                    required.remove(field_name)

    metrics = EvaluationMetrics(
        task_summary=task_summary,
        rules=all_rules,
        expected_output_schema=expected_output_schema,
    )

    logger.info(
        'Task %s | generated %d evaluation rules (%d task, %d skill, %d general; excluded=%s)',
        task.task_id,
        len(all_rules),
        len(task_rules),
        len(extra_rules),
        len(general_rules),
        excluded_ids or 'none',
    )

    # Attach parsed metrics to the parent span for Langfuse tracing
    tracer.update_span(
        parent_span,
        output=metrics.model_dump(mode='json'),
    )

    return metrics


# ---------------------------------------------------------------------------
# Post-plan rubric augmentation
# ---------------------------------------------------------------------------

_AUGMENT_METRICS_TOOL: dict = {
    'name': 'submit_augmented_rules',
    'description': (
        'Submit additional plan-derived evaluation rules that could not '
        'have been identified before the plan was generated.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['rules'],
        'properties': {
            'rules': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['rule_id', 'description', 'check_instruction'],
                    'properties': {
                        'rule_id': {
                            'type': 'string',
                            'description': 'Short ID like "P1", "P2", etc.  Use P prefix.',
                        },
                        'description': {
                            'type': 'string',
                            'description': 'What this plan-derived rule checks.',
                        },
                        'check_instruction': {
                            'type': 'string',
                            'description': 'How the evaluator should verify this rule.',
                        },
                        'severity': {
                            'type': 'string',
                            'enum': ['required', 'advisory'],
                            'description': 'Defaults to "advisory".',
                        },
                    },
                },
                'description': (
                    'Plan-derived evaluation rules (0-4).  Only include rules '
                    'that the plan reveals but the pre-plan rubric could not '
                    'know.  Return an empty array if the existing rubric is '
                    'sufficient.'
                ),
            },
        },
    },
}

_DEFAULT_AUGMENT_MODEL = 'claude-haiku-4-5-20251001'


def augment_metrics(
    plan_text: str,
    existing_metrics: EvaluationMetrics,
    tracer: AgentTracer,
    parent_span: Any = None,
    call_budget: CallBudget | None = None,
    model: str | None = None,
) -> list[EvaluationRule]:
    """Augment evaluation metrics with plan-derived criteria.

    Makes a single cheap LLM call (Haiku) to inspect the plan and
    identify evaluation criteria that the pre-plan rubric missed.

    Returns the list of new rules (already appended to
    ``existing_metrics.rules``).  Returns an empty list if no
    augmentation is needed or the call fails.
    """
    _augment_model = model or _DEFAULT_AUGMENT_MODEL

    system = load_prompt('metrics_augmenter')

    existing_rubric = existing_metrics.to_prompt()

    user_content = (
        f'## Agent Plan\n\n{plan_text}\n\n'
        f'## Existing Rubric\n\n{existing_rubric}\n\n'
        'Identify any additional plan-derived rules not already covered above.'
    )

    try:
        response = _client.messages.create(
            model=_augment_model,
            max_tokens=1024,
            system=[
                {'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}
            ],
            tools=[_AUGMENT_METRICS_TOOL],
            tool_choice={'type': 'any'},
            messages=[{'role': 'user', 'content': user_content}],
        )

        if call_budget is not None:
            call_budget.consume()

        tracer.llm_call(
            model=_augment_model,
            prompt=[{'role': 'user', 'content': user_content}],
            response=[b.model_dump() for b in response.content],
            name='augment-evaluation-metrics',
            parent=parent_span,
            usage=response.usage,
        )

        new_rules: list[EvaluationRule] = []
        for block in response.content:
            if block.type == 'tool_use' and block.name == 'submit_augmented_rules':
                for rule_data in block.input.get('rules', []):
                    rule = EvaluationRule(
                        rule_id=rule_data.get('rule_id', f'P{len(new_rules) + 1}'),
                        category='plan_derived',
                        description=rule_data.get('description', ''),
                        check_instruction=rule_data.get('check_instruction', ''),
                        severity=rule_data.get('severity', 'advisory'),
                    )
                    new_rules.append(rule)
                break

        if new_rules:
            existing_metrics.rules.extend(new_rules)
            logger.info(
                'Augmented rubric with %d plan-derived rules: %s',
                len(new_rules),
                [r.rule_id for r in new_rules],
            )

    except Exception:
        logger.warning(
            'Plan-based rubric augmentation failed — continuing with existing rubric',
            exc_info=True,
        )
        return []
    else:
        return new_rules
