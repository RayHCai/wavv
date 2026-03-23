from __future__ import annotations

from typing import Any

import anthropic

from agent_runtime.context import format_context_manifest
from agent_runtime.observability import AgentTracer
from agent_runtime.tools.excel_toolkit_schemas import TOOLKIT_REFERENCE_BLOCK
from shared.constants import ToolName
from shared.types import (
    AgentPlan,
    CallBudget,
    ContextManifestEntry,
    EvidenceLedger,
    PlanStep,
    SelfEvaluation,
    SkillConfig,
    TaskRequest,
)

_client = anthropic.Anthropic()

_MAX_CONTEXT_DOC_LEN = 8000
_MAX_PRIOR_OUTPUT_LEN = 4000

# Tool schema


def _build_plan_tool(allowed_tools: list[str]) -> dict:
    """Build the create_plan tool definition with an enum-constrained tool field."""
    tool_property: dict = {'type': 'string'}
    if allowed_tools:
        tool_property['enum'] = list(allowed_tools)
    return {
        'name': 'create_plan',
        'description': (
            'Create a step-by-step execution plan for the task. '
            'Each step should reference the tool it will use (if any). '
            'The tool field must be one of the allowed tool names exactly.'
        ),
        'input_schema': {
            'type': 'object',
            'required': ['steps'],
            'properties': {
                'steps': {
                    'type': 'array',
                    'items': {
                        'type': 'object',
                        'required': ['step_number', 'description'],
                        'properties': {
                            'step_number': {'type': 'integer'},
                            'description': {'type': 'string'},
                            'tool': tool_property,
                            'inputs': {'type': 'object'},
                            'mcp_required': {
                                'type': 'boolean',
                                'description': (
                                    'Set to false if this step can proceed without MCP '
                                    'connectivity (e.g. local analysis, drafting). '
                                    'Default is true for steps using mcp_ tools.'
                                ),
                                'default': True,
                            },
                            'timeout_seconds': {
                                'type': 'integer',
                                'description': (
                                    'Optional per-step timeout in seconds. Only set for '
                                    'steps expected to take significantly longer or '
                                    'shorter than default. E.g. file downloads: 180, '
                                    'sub-agent: 300.'
                                ),
                            },
                            'max_llm_calls': {
                                'type': 'integer',
                                'description': (
                                    'Optional LLM call budget for this step. Set higher '
                                    '(8-12) for complex research steps. Set lower (3-5) '
                                    'for simple download or inspection steps.'
                                ),
                            },
                            'depends_on': {
                                'type': 'array',
                                'items': {'type': 'integer'},
                                'description': (
                                    'Step numbers this step depends on. A step will not '
                                    'execute until all its dependencies have completed. '
                                    'Use this to express data flow: e.g. an analysis step '
                                    'depends on the extraction step that produces its '
                                    'input. Steps with no dependencies can run in parallel.'
                                ),
                            },
                            'expected_output': {
                                'type': ['object', 'null'],
                                'properties': {
                                    'type': {
                                        'type': 'string',
                                        'enum': [
                                            'numeric_data',
                                            'document_text',
                                            'structured_json',
                                            'file_path',
                                            'search_results',
                                            'draft_text',
                                        ],
                                        'description': 'The kind of output this step should produce.',
                                    },
                                    'required_fields': {
                                        'type': 'array',
                                        'items': {'type': 'string'},
                                        'description': 'Field names or keys expected in the output.',
                                    },
                                    'min_numeric_values': {
                                        'type': 'integer',
                                        'description': 'Minimum count of numeric values expected (for extraction steps).',
                                    },
                                },
                                'description': (
                                    'Optional output contract for this step. Declare what '
                                    'this step should produce so validation can catch failures. '
                                    'Set for extraction steps (type="numeric_data", min_numeric_values=1), '
                                    'download steps (type="file_path"), and analysis steps '
                                    '(type="structured_json", required_fields=[...]).'
                                ),
                            },
                        },
                    },
                }
            },
        },
    }


def _format_context_documents(documents: list[dict]) -> str:
    """Render fetched context documents into a text block for the prompt."""
    if not documents:
        return ''
    parts = ['Context documents retrieved via MCP:\n']
    for i, doc in enumerate(documents, 1):
        uri = doc.get('uri', f'document-{i}')
        content = doc.get('content', '')
        original_len = len(content)
        if original_len > _MAX_CONTEXT_DOC_LEN:
            content = content[:_MAX_CONTEXT_DOC_LEN]
            parts.append(
                f'--- [{uri}] ---\n'
                f'[TRUNCATED: original was {original_len:,} chars, '
                f'showing first {_MAX_CONTEXT_DOC_LEN:,}]\n'
                f'{content}\n... [truncated]\n'
            )
        else:
            parts.append(f'--- [{uri}] ---\n{content}\n')
    return '\n'.join(parts)


def plan(  # noqa: PLR0912, PLR0915
    task: TaskRequest,
    skill: SkillConfig,
    tracer: AgentTracer,
    parent_span: Any = None,
    context_documents: list[dict] | None = None,
    context_manifest: list[ContextManifestEntry] | None = None,
    prior_evaluation: SelfEvaluation | None = None,
    prior_output: Any = None,
    mcp_tools: list[dict] | None = None,
    call_budget: CallBudget | None = None,
    downloaded_files: list[dict] | None = None,
    step_execution_summary: list[dict] | None = None,
    evidence_ledger: EvidenceLedger | None = None,
) -> AgentPlan:
    """
    Call the LLM to produce a structured plan for *task* given *skill* config.

    Parameters
    ----------
    context_documents:
        Documents fetched via MCP before planning. Injected into the prompt
        so the plan is grounded in real data.
    context_manifest:
        Manifest of what was resolved vs. what failed during context fetch.
    prior_evaluation:
        If this is a re-plan, the self-evaluation from the previous attempt.
    prior_output:
        If this is a re-plan, the output of the previous execution.
    call_budget:
        Tracks total LLM calls across the task.

    Returns an AgentPlan with ordered PlanStep objects.
    """
    # Resolve model: use 'replan' phase if this is a revision, else 'plan'
    is_replan = prior_evaluation is not None
    phase = 'replan' if is_replan else 'plan'
    model = skill.resolve_model(phase, task.complexity)

    system = (
        f'{skill.instructions}\n\n'
        f'Allowed tools: {skill.allowed_tools}. '
        f'Max steps: {skill.max_steps}. '
        'Break the task into concrete, ordered steps using the create_plan tool.\n\n'
        '## Direct tool usage — minimize sub-agent spawning\n\n'
        'For research and document retrieval, plan steps that call MCP '
        'tools DIRECTLY (they are available as mcp_-prefixed tools, e.g. '
        'mcp_search_documents) — do NOT plan sub-agent steps for simple '
        'lookups. Sub-agents add multi-round-trip latency and should ONLY '
        'be used when the sub-task requires a distinctly different role '
        '(e.g. drafting after analysis).\n\n'
        '## Document handling strategy\n\n'
        'When planning steps that involve documents, choose the right approach:\n\n'
        '- **Understanding document content** (summarizing, extracting info, '
        'answering questions): plan a step that calls the appropriate '
        'mcp_-prefixed OCR / document-reading tool. This is the fastest way '
        'to read and comprehend a document.\n\n'
        '- **Manipulating or producing a file** (editing spreadsheet cells, '
        'generating a new Excel/Word file, transforming structured data): '
        'plan a step to download_file the actual file (using a download URL '
        'obtained via an mcp_ tool), then a step using the local file tools '
        '(file_excel_read, file_excel_write, file_word_read, etc.) to '
        'operate on it directly. This preserves full document structure — '
        'especially important for Excel files with formulas, multiple '
        'sheets, or tabular data.\n\n'
        '## Excel extraction and analysis separation\n\n'
        'When a step requires inspecting Excel files and then reasoning about '
        'the extracted data:\n'
        '1. Plan an extraction step using python3 with the pre-loaded '
        '`excel_toolkit` module (trace_formula, fuzzy_match_header, '
        'extract_labeled_column, subset_sum_match, sheet_names, cell_range). '
        'These utilities handle edge cases that raw openpyxl scripts miss.\n'
        '2. Plan a separate analysis step using spawn_sub_agent with '
        'system_prompt_id="analysis" that receives the extraction output\n'
        'Do not combine extraction and tax reasoning in a single step.\n\n'
        '## Gathering additional information\n\n'
        'When the pre-fetched context is insufficient, plan steps that call '
        'the appropriate MCP tools directly. Browse the available MCP tool '
        'list (below) to find the right tool for each task — search tools, '
        'chat/conversation tools, document retrieval tools, etc.\n\n'
        '- Each query step should build on findings from prior steps.\n'
        '- When the question requires external tax or legal knowledge (IRC '
        'sections, state conformity rules, Treasury Regulations, etc.) that '
        'is not present in the pre-fetched documents, use the appropriate '
        'MCP tool with its external-search capability if available.\n\n'
        '## RAG citation resolution (automatic)\n\n'
        'MCP tool responses may contain citations with chunk IDs in the '
        'format `[ID: <chunk_id>]`. These chunks are **automatically '
        'resolved** — the full source text is appended to the tool result. '
        'You do NOT need to plan separate chunk-retrieval steps.\n\n'
        '## MCP dependency marking\n\n'
        'For each step, set `mcp_required` to `false` if the step can '
        'produce useful output even when MCP tools are unavailable (e.g. '
        'local analysis steps, drafting from already-retrieved data, '
        'Python computation). Steps that primarily call mcp_ tools for '
        'data retrieval should keep `mcp_required: true` (the default).\n\n'
        '## Step dependencies — declare relationships, not positions\n\n'
        'Each step should declare `depends_on` with the step numbers it '
        'requires data from:\n\n'
        '- Steps that **interpret or apply tax law** (analysis, conclusions) '
        'must depend on a prior research or context retrieval step that '
        'provides the legal authority.\n'
        '- Steps that **analyze entity-specific data** (Excel extraction, '
        'workpaper analysis) must depend on a download or context retrieval '
        'step.\n'
        '- Steps that **draft responses** must depend on all analysis steps '
        'whose findings they incorporate.\n'
        '- Steps that **produce structured JSON output** must depend on all '
        'steps that contribute to any output field.\n'
        '- Steps with **no dependencies** (downloads with known URLs, '
        'independent lookups) can declare `depends_on: []` and may run in '
        'parallel.\n\n'
        'The system will use these dependencies to determine execution order. '
        'Steps whose dependencies are all satisfied will execute concurrently '
        'when possible.\n\n'
        'Prefer deterministic operations (download, file inspection, '
        'computation) before non-deterministic ones (RAG, LLM analysis) by '
        'making the latter depend on the former.\n\n'
        '## Grounding constraint — research before conclusions\n\n'
        'Legal conclusions must be grounded in retrieved authority:\n'
        '- Before citing any IRC section, Treasury Regulation, or state '
        'statute, a step must have retrieved that authority via an MCP '
        'research tool. The citing step must declare `depends_on` the '
        'research step.\n'
        '- Before analyzing entity-specific data (financial figures, filing '
        'details), the relevant documents must have been retrieved or '
        'downloaded. The analysis step must depend on the retrieval step.\n\n'
        'This naturally places research and context gathering early in the '
        "plan. Simple notices that don't require external research can skip "
        'research steps entirely — the constraint is on relationships, not '
        'on step count.'
    )

    # Inject skip-discovery directive when context has downloadable resources
    if context_manifest:
        downloadable = [
            m for m in context_manifest if m.downloadable and m.download_url
        ]
        if downloadable:
            system += (
                '\n\n## Pre-resolved downloadable resources — skip RAG discovery\n\n'
                'The following resources have already been located and have '
                'download URLs. Do NOT use RAG/conversation tools to search '
                'for these — go directly to download_file:\n'
                + '\n'.join(
                    f'  - {m.resource_id} ({m.resource_type})' for m in downloadable
                )
                + '\n\nReserve RAG calls only for documents NOT in this list.'
            )

    # Inject MCP tool catalog so the planner can reference real tool names
    if mcp_tools:
        from agent_runtime.tools.mcp_client import MCP_TOOL_PREFIX

        tool_lines = []
        for t in mcp_tools:
            name = t.get('name', '')
            if not name:
                continue
            desc = t.get('description', '')
            prefixed = f'{MCP_TOOL_PREFIX}{name}'
            tool_lines.append(f'  - {prefixed}: {desc}' if desc else f'  - {prefixed}')

        system += (
            '\n\n## Available MCP tools\n'
            'The following tools are available as first-class tools '
            '(call them directly by name):\n' + '\n'.join(tool_lines)
        )

    # Inject Excel toolkit API reference so the planner knows exact signatures
    if ToolName.PYTHON in skill.allowed_tools:
        system += '\n\n' + TOOLKIT_REFERENCE_BLOCK

    # Conditional fallback guidance: RAG data as secondary source
    system += (
        '\n\n## Conditional fallback: RAG data as secondary source\n\n'
        'If a step that extracts numeric data from Excel fails after retries, '
        'the system will automatically check if RAG chunks from prior search '
        'steps contain markdown tables with the same data. If found, the data '
        'will be used as a secondary source with low confidence. This is a '
        'fallback — always prefer programmatic extraction when possible.'
    )

    # Build user message with context and optional re-plan feedback
    parts: list[str] = [
        f"Task description: {task.input_context.get('task_description', '')}",
        f'Input context: {task.input_context}',
    ]

    # Inject context manifest (item 3)
    manifest_text = format_context_manifest(context_manifest or [])
    if manifest_text:
        parts.append(manifest_text)

    # Inject context documents
    context_text = _format_context_documents(context_documents or [])
    if context_text:
        parts.append(context_text)

    # Inject re-plan feedback
    if prior_evaluation is not None:
        parts.append(
            '\n--- REVISION REQUIRED ---\n'
            'A previous execution attempt did not meet the requirements.\n'
            f'Evaluation score: {prior_evaluation.score}/10\n'
            f'Feedback: {prior_evaluation.feedback}\n'
            f'Issues to address:\n'
            + '\n'.join(f'  - {issue}' for issue in prior_evaluation.issues)
        )

        # Per-step execution details for targeted re-planning
        if prior_evaluation.step_feedback:
            parts.append(
                '\nPer-step execution details:\n'
                + '\n'.join(
                    f'  - {detail}' for detail in prior_evaluation.step_feedback
                )
            )

        # Carry forward cached downloads so re-plan skips re-discovery
        if downloaded_files:
            parts.append(
                '\n## Already-downloaded files (cached — do NOT re-download or re-discover)\n\n'
                'These files are already on the local filesystem. Use them directly '
                'in file tool steps (file_excel_read, file_pdf_read, etc.):\n'
                + '\n'.join(
                    f'  - {f["document_id"]}: {f["path"]} '
                    f'({f["filename"]}, {f["size_bytes"]:,} bytes)'
                    for f in downloaded_files
                )
                + '\n\nStart your plan from programmatic inspection of these files.'
            )

        # Structured execution summary for targeted re-planning
        if step_execution_summary:
            import json

            parts.append(
                '\n## Structured execution summary\n\n'
                'Per-step breakdown of the previous attempt:\n'
                f'{json.dumps(step_execution_summary, indent=2)}\n\n'
                'Use this to understand which steps produced useful data '
                'and which need a different approach.'
            )

        # Inject evidence ledger so re-plan knows what was already found
        # (compact form to conserve context window)
        if evidence_ledger is not None and (
            evidence_ledger.entries or evidence_ledger.gaps
        ):
            parts.append(
                '\n## Evidence already collected (CARRY FORWARD)\n\n'
                'The following findings and gaps were recorded across previous '
                'attempts. Do NOT plan steps to re-extract values that are '
                'already recorded. Focus your revised plan on filling the gaps '
                'listed below.\n\n' + evidence_ledger.to_compact_summary()
            )

        if prior_output is not None:
            output_str = str(prior_output)
            if len(output_str) > _MAX_PRIOR_OUTPUT_LEN:
                output_str = output_str[:_MAX_PRIOR_OUTPUT_LEN] + '\n... [truncated]'
            parts.append(f'\nPrevious output (for reference):\n{output_str}')
        parts.append(
            '\nCreate a revised plan that addresses the issues above. '
            'You may reuse successful parts of the previous approach.'
        )

    user_content = '\n\n'.join(parts)
    messages = [{'role': 'user', 'content': user_content}]

    plan_tool = _build_plan_tool(skill.allowed_tools)

    response = _client.messages.create(
        model=model,
        max_tokens=2048 if is_replan else 1024,
        system=system,
        tools=[plan_tool],
        tool_choice={'type': 'any'},
        messages=messages,
    )

    # Track LLM call in budget
    if call_budget is not None:
        call_budget.consume()

    tracer.llm_call(
        model=model,
        prompt=messages,
        response=[b.model_dump() for b in response.content],
        name='planning-llm' if not is_replan else 're-planning-llm',
        parent=parent_span,
    )

    steps: list[PlanStep] = []
    for block in response.content:
        if block.type == 'tool_use' and block.name == 'create_plan':
            for s in block.input.get('steps', []):
                steps.append(PlanStep(**s))
            break

    return AgentPlan(task_id=task.task_id, steps=steps)
