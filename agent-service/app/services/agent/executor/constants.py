from __future__ import annotations

import re

from app.core.constants import ModelName, ToolName, TruncationLimit
from app.services.agent.llm_utils import system_with_cache

# ---------------------------------------------------------------------------
# Structural constants (not driven by complexity)
# ---------------------------------------------------------------------------

# Conversation history persistence
_CONVERSATION_HISTORY_SUBDIR = 'conversations'
_SEARCH_MAX_RESULTS = 20
_SEARCH_CONTEXT_CHARS = 500

_COMPRESS_THRESHOLD = TruncationLimit.COMPRESS_THRESHOLD

# Nudge heuristics (hardcoded — not per-skill configurable)
_NUDGE_IDLE_ROUNDS = 5
_NUDGE_COOLDOWN = 3
_LOW_BUDGET_ROUNDS_THRESHOLD = 5  # remaining rounds to trigger low-budget nudge
_READ_STAGNATION_MIN_UNPRODUCTIVE = (
    3  # consecutive unproductive rounds for read stagnation
)
_STALE_NEEDS_BUDGET_FRACTION = 0.6
_MIN_RESOLVED_FOR_SINGLE_SOURCE_WARN = 2

# Final-round synthesis guard: when the agent has used this fraction of its
# total rounds without producing output (via submit_output), inject a hard
# nudge demanding immediate synthesis.  Fires once per execution.
_SYNTHESIS_GUARD_THRESHOLD = 0.65
_URGENT_CHECKPOINT_THRESHOLD = 0.7

# Fuzzy stagnation: detect near-identical tool sets that alternate
_FUZZY_STAGNATION_WINDOW = 6
_FUZZY_STAGNATION_OVERLAP = 0.8  # 80% tool-name overlap = stagnating

# Loop structural constants — never scale with task complexity.
_CHECKPOINT_INTERVAL = 5
_ERROR_CIRCUIT_BREAKER_THRESHOLD = 5
# Transient errors (timeouts, rate limits) are not counted toward the
# persistent-error circuit breaker, but if the *same* tool keeps hitting
# transient failures it is clearly unusable for this execution.  Trip the
# breaker after this many cumulative transient errors per tool.
_TRANSIENT_CIRCUIT_BREAKER_THRESHOLD = 6

# Early-answer checkpoint — fires once in the first half of execution
# when extracted_values increase, to detect answer-complete states early.
_EARLY_ANSWER_MAX_PROGRESS = 0.50

# Dynamic budget cap margins (extra rounds allowed after cap triggers)
_EARLY_ANSWER_CAP_MARGIN = 5  # after Haiku confirms answer complete
_INTERVAL_CAP_MARGIN = 5  # after interval-based reclassification
_RECLASS_CHECK_INTERVAL = 5  # check reclassification every N rounds

# Heuristic thresholds for tool-handler nudges
_NEGATIVE_FINDING_MAX_LEN = 200
_SMALL_FILE_MAX_ROWS = 5
_KEYWORD_DUMP_MIN_WORDS = 8  # min words to flag query as keyword dump

# Document summarization: texts at or below this character count are
# summarized in a single LLM pass; longer texts use multi-segment chunking.
_SUMMARY_SINGLE_PASS_LIMIT = 6000

# Consecutive low-relevance retrievals before re-firing task-data nudge
_LOW_RELEVANCE_REFIRE_THRESHOLD = 2

# Total retrieval calls before critical task-data nudge
_CRITICAL_RETRIEVAL_THRESHOLD = 4

# Retrieval pivot: min calls before considering search strategy pivot
_RETRIEVAL_PIVOT_MIN_CALLS = 2
# Open questions: min lines before triggering early pivot
_OPEN_QUESTIONS_MIN_LINES = 2

# Retrieval tool names (inner, without MCP prefix).  These get special
# error handling: a single server error returns an empty-with-warning
# result and immediately disables the tool so the model moves on rather
# than retrying a broken data source.
_RETRIEVAL_TOOL_NAMES = frozenset(
    (
        'retrieve_internal',
        'retrieve_external',
    )
)

# Sufficiency gate — max times we reject a premature exit
_MAX_SUFFICIENCY_BOUNCES = 2

# Metadata leak gate — max times we reject submit_output for leaked
# chunk metadata before accepting and relying on post-loop normalization
_MAX_METADATA_LEAK_REJECTIONS = 2

# Citation gate — max times we reject submit_output for missing [N]
# citation markers when the citation registry has registered sources
_MAX_CITATION_REJECTIONS = 2

# Plan amendment — max lightweight plan revisions per execution
_MAX_PLAN_AMENDMENTS = 3

# Context materialization — write large tool results to workspace files
_MATERIALIZATION_THRESHOLD = TruncationLimit.MATERIALIZATION_THRESHOLD
_MATERIALIZATION_MODEL = ModelName.HAIKU
_MATERIALIZATION_SUBDIR = 'context'

# ---------------------------------------------------------------------------
# Tool cost tiers — used for cost-aware tool selection prompting
# ---------------------------------------------------------------------------

_TOOL_COST_TIERS: dict[str, str] = {
    ToolName.BASH: 'cheap',
    ToolName.DOWNLOAD: 'cheap',
    ToolName.EXCEL_INSPECT: 'cheap',
    ToolName.EXCEL_READ_RANGE: 'cheap',
    ToolName.HTTP_CALL: 'medium',
    ToolName.PYTHON: 'medium',
    ToolName.SPAWN_SUB_AGENT: 'expensive',
    ToolName.SPAWN_SUB_AGENTS: 'expensive',
    ToolName.WEB_SEARCH: 'medium',
    ToolName.WEB_FETCH: 'medium',
    ToolName.SITE_TRAVERSE: 'expensive',
    ToolName.UPLOAD_DOCUMENT: 'cheap',
}

_MCP_CHEAP_PATTERNS = ('get_', 'download_', 'list_', 'read_')
_MCP_EXPENSIVE_PATTERNS = ('create_', 'analyze_', 'search_', 'retrieve_')

# ---------------------------------------------------------------------------
# Human-readable display names for streaming UI
# ---------------------------------------------------------------------------

_TOOL_DISPLAY_NAMES: dict[str, str] = {
    ToolName.BASH: 'Bash',
    ToolName.PYTHON: 'Python',
    ToolName.DOWNLOAD: 'Download File',
    ToolName.EXCEL_INSPECT: 'Excel Inspect',
    ToolName.EXCEL_READ_RANGE: 'Excel Read Range',
    ToolName.HTTP_CALL: 'HTTP Request',
    ToolName.WEB_SEARCH: 'Web Search',
    ToolName.WEB_FETCH: 'Web Fetch',
    ToolName.SITE_TRAVERSE: 'Site Crawl',
    ToolName.SPAWN_SUB_AGENT: 'Sub-Agent',
    ToolName.SPAWN_SUB_AGENTS: 'Sub-Agents',
    ToolName.HUMAN_INPUT: 'Ask User',
    ToolName.UPLOAD_DOCUMENT: 'Upload Document',
    'file_excel_read': 'Read Excel',
    'file_excel_write': 'Write Excel',
    'file_word_read': 'Read Word',
    'file_word_write': 'Write Word',
    'file_pdf_read': 'Read PDF',
    'scratch_pad': 'Scratch Pad',
    'search_conversation_history': 'Search History',
    'lookup_skill': 'Lookup Skill',
    'update_evidence': 'Update Evidence',
    'submit_output': 'Submit Output',
    # MCP tools — explicit names for acronyms and clarity
    'mcp_get_document': 'Get Document',
    'mcp_get_document_download_url': 'Get Document Download URL',
    'mcp_get_ocr_download_url': 'Get OCR Download URL',
    'mcp_get_document_ocr_download_url': 'Get Document OCR Download URL',
    'mcp_agent_upload_document': 'Agent Upload Document',
    'mcp_agent_confirm_upload': 'Agent Confirm Upload',
    'mcp_get_projects': 'List Projects',
    'mcp_get_project': 'Get Project',
    'mcp_get_tasks': 'List Tasks',
    'mcp_get_task': 'Get Task',
    'mcp_list_sections': 'List Sections',
    'mcp_list_task_comments': 'List Task Comments',
    'mcp_list_project_members': 'List Project Members',
    'mcp_retrieve_internal': 'Search Documents',
    'mcp_retrieve_external': 'Search Tax Library',
}

# Words that should always be fully uppercased in auto-generated display names.
_ACRONYMS: frozenset[str] = frozenset({'url', 'ocr', 'pm', 'api', 'id', 's3'})


def get_tool_display_name(tool_name: str) -> str:
    """Return a human-readable display name for *tool_name*.

    Built-in and known MCP tools are looked up from a hard-coded map.
    Unknown tools (e.g. dynamically added MCP tools) have the ``mcp_``
    prefix stripped and the remainder converted from snake_case to
    Title Case, with common acronyms uppercased.
    """
    mapped = _TOOL_DISPLAY_NAMES.get(tool_name)
    if mapped:
        return mapped
    # Fallback: strip mcp_ prefix, title-case with acronym awareness
    raw = tool_name
    if raw.startswith('mcp_'):
        raw = raw[4:]
    return ' '.join(
        w.upper() if w in _ACRONYMS else w.capitalize() for w in raw.split('_')
    )


_COST_AWARENESS_PROMPT = (
    '\n\n## Tool Cost Awareness\n\n'
    'Tools are annotated with cost tiers: [Cost: cheap], [Cost: medium], [Cost: expensive].\n'
    'Before calling a tool, consider what information you need and pick the cheapest tool '
    'that provides it:\n'
    '- Prefer direct file access over search when you know the document ID\n'
    '- Prefer excel_inspect before excel_read_range (both are cheap, but inspect reveals structure first)\n'
    '- Retrieval searches (retrieve_internal, retrieve_external) are the PRIMARY '
    'way to find supporting documents (workpapers, schedules, breakdowns). '
    'Use them after checking task comments and linked files.\n'
    '- Prefer single MCP calls over sub-agent spawns for simple lookups\n'
    '- Use sub-agents only when genuinely parallel independent work is needed\n'
    '- Track your remaining budget — when running low, skip expensive tools entirely\n\n'
    '## CRITICAL: Resource Enumeration First\n\n'
    'When your input context references a task_id, project_id, or section_id, '
    'enumerate available resources BEFORE doing retrieval searches:\n'
    '1. Call mcp_get_task to see the task details, linked files, and OTP code\n'
    '2. Call mcp_list_task_comments to read comments — they often contain the '
    'answer or critical context (rules, references, prior analysis)\n'
    '3. Open any linked files (download + read) since they are directly relevant\n'
    '4. Then call mcp_retrieve_internal to search for supporting documents '
    '(workpapers, schedules, prior-year returns, etc.) that contain the '
    'detailed data needed to answer the question\n\n'
    'IMPORTANT: Steps 1-3 give you task context. Step 4 (retrieve_internal) '
    'gives you the actual supporting documents. Do NOT skip step 4 — task '
    'comments and linked files alone rarely contain enough data to produce '
    'a complete answer. Retrieval searches find the workpapers and schedules '
    'that contain the numbers, breakdowns, and details you need.\n\n'
    '## Memory Strategy\n\n'
    'You have three memory tiers — use each for its purpose:\n'
    '1. **scratch_pad** — Lean index of key values AND reasoning decisions. '
    'Record WHY a value matters, not just WHAT it is. '
    'Example: "Total deductions: $290,929,708 [1] — need to verify against '
    'Schedule K"\n'
    '   The scratch pad is for:\n'
    '   - Key values with context (amounts, names, dates, IDs)\n'
    '   - Reasoning decisions you will need later (assumptions, interpretive '
    'choices)\n'
    '   - Cross-document connections (relationships between data in separate '
    'tool outputs)\n'
    '   NOT for: full text, document excerpts, or data already in tool outputs.\n'
    '2. **search_conversation_history** — Full-content recall. Use this to '
    'look up complete tool outputs, document text, or retrieval chunks from '
    'earlier rounds. This is your primary way to revisit detailed content.\n'
    '3. **Tool outputs / downloaded files** — The raw data itself. Re-read '
    'workspace files or re-inspect tools when you need exact content.\n\n'
    'The scratch pad is a quick-reference index, not a content store. '
    'Keep it under 20 lines of extracted_values.\n\n'
    '## Information Needs Tracking\n\n'
    'Use the `information_needs` tool to track what data you still need to '
    'find. When a retrieved document references amounts, entities, or issues '
    'that you cannot yet explain from your current evidence, add them as new '
    'information needs before continuing. The submit_output gate rejects '
    'output if any declared need has status "not_attempted".\n\n'
    '## Reasoning Transparency\n\n'
    'Before each tool call, write ONE sentence explaining:\n'
    '- WHAT you are about to do\n'
    '- WHY (which information need or gap this addresses)\n'
    'This helps the system track your progress and detect stalls early.'
)

# ---------------------------------------------------------------------------
# Error classification for circuit breaker
# ---------------------------------------------------------------------------

_TRANSIENT_ERROR_PATTERNS = (
    'timeout',
    'timed out',
    'rate limit',
    'rate_limit',
    '429',
    '503',
    '502',
    '504',
    'connection',
    'connect',
    'temporarily unavailable',
    'service unavailable',
    'retry',
    'overloaded',
    'too many requests',
)

_PERSISTENT_ERROR_PATTERNS = (
    '401',
    '403',
    '404',
    'unauthorized',
    'forbidden',
    'not found',
    'invalid',
    'permission denied',
    'authentication',
    'does not exist',
)

# Inner MCP tool name substrings that indicate a "fetch download URL" call.
# When the requested document is already in the download manifest with a
# valid file on disk, these calls are intercepted and a synthetic result
# is returned so the LLM never issues a redundant download_file call.
_DOWNLOAD_URL_TOOL_PATTERNS = ('download_url',)

# Async poll limiter
_ASYNC_MAX_POLLS = 2

# Spiral detection — exact-match repeated calls
_SPIRAL_REPEAT_THRESHOLD = 3

# Raw-truncation detection: when the text is just a truncated blob
# (no Docling extraction) and exceeds this character length, skip
# materialization summaries — they would bloat context.
_RAW_TRUNCATION_MIN_LEN = 1200

# Retrieval-rate spiral — retrievals without a scratch_pad write
_RETRIEVAL_WITHOUT_WRITE_THRESHOLD = 3

# Hard-block retrieval after this many spiral nudge fires.  On the Nth
# fire the spiral nudge becomes a BLOCKING instruction that prevents any
# further retrieval tool calls and forces immediate synthesis.
_RETRIEVAL_SPIRAL_HARD_BLOCK_FIRES = 2

# Fruitless-retrieval detection — score-based pivot triggers.
# A retrieval is "low relevance" when ALL returned chunk scores fall below
# this threshold.  After _LOW_RELEVANCE_CONSECUTIVE_THRESHOLD consecutive
# low-relevance retrievals, or _TOTAL_RETRIEVAL_PIVOT_THRESHOLD total
# retrieval calls with no meaningful extracted values, inject a hard pivot
# nudge directing the agent to alternative data sources (task comments,
# direct file download, linked documents).
_LOW_RELEVANCE_SCORE_THRESHOLD = 0.45
_LOW_RELEVANCE_CONSECUTIVE_THRESHOLD = 3
_TOTAL_RETRIEVAL_PIVOT_THRESHOLD = 5

# Max total chars of pinned skills injected into dynamic context.
# Beyond this limit, older skills are dropped to prevent context bloat
# that triggers aggressive truncation and evicts tool results.
_PINNED_SKILLS_MAX_CHARS = 30_000

# ---------------------------------------------------------------------------
# Plan step injection (lightweight self-alignment, no extra LLM call)
# ---------------------------------------------------------------------------

_PLAN_ALIGNMENT_INTERVAL = 3  # inject every N rounds

# ---------------------------------------------------------------------------
# Sufficiency gate — prevent premature output
# ---------------------------------------------------------------------------

_PLACEHOLDER_PATTERNS = re.compile(
    r'\b(TBD|TODO|PLACEHOLDER|N/?A|unknown|not\s+found|pending)\b|'
    r'\[DRAFT\b',
    re.IGNORECASE,
)

# ---------------------------------------------------------------------------
# Lightweight plan amendment
# ---------------------------------------------------------------------------

_AMENDMENT_MODEL = ModelName.HAIKU

_ALIGNMENT_SYSTEM = system_with_cache(
    "You check whether an agent's working state (hypothesis + open questions) "
    'still aligns with the current plan phase. Determine if the agent has '
    'discovered information that makes the plan phase irrelevant or misdirected.'
)

_AMENDMENT_SYSTEM = system_with_cache(
    'You revise execution plan phases based on new information discovered '
    'by the agent. Produce a revised plan phase that reflects what the agent '
    'has learned. Keep the same structure but adjust strategy based on findings. '
    'Be concise (max 300 words). Output ONLY the revised plan text.'
)

_ALIGNMENT_CHECK_TOOL: dict = {
    'name': 'check_alignment',
    'description': 'Check if scratch pad state aligns with plan phase intent.',
    'input_schema': {
        'type': 'object',
        'required': ['aligned', 'reason'],
        'properties': {
            'aligned': {
                'type': 'boolean',
                'description': (
                    'True if the scratch pad state is consistent with '
                    'the plan phase intent.'
                ),
            },
            'reason': {
                'type': 'string',
                'description': (
                    'Brief explanation of why alignment holds or diverges.'
                ),
            },
        },
    },
}

# ---------------------------------------------------------------------------
# Streaming LLM call helper
# ---------------------------------------------------------------------------

# Throttle: only push at most one content_delta per N text deltas to avoid
# hammering core-api when the model emits many tiny tokens.
_CONTENT_DELTA_FLUSH_CHARS = 32

# ---------------------------------------------------------------------------
# Internal tool schemas
# ---------------------------------------------------------------------------

_EVIDENCE_TOOL_NAME = 'update_evidence'

_EVIDENCE_TOOL_SCHEMA: dict = {
    'name': _EVIDENCE_TOOL_NAME,
    'description': (
        'Record findings or gaps in the evidence ledger. Prefer action="batch" '
        'to record multiple findings in a single call. Also supports single '
        'actions: add_entry, add_gap, add_document_ref, cite_source.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': [
                    'add_entry',
                    'add_gap',
                    'add_document_ref',
                    'cite_source',
                    'batch',
                ],
                'description': (
                    'add_entry: record an extracted value; '
                    'add_gap: record a missing value; '
                    'add_document_ref: record a document reference; '
                    'cite_source: register a URL for citation (returns [N] marker)'
                ),
            },
            'field_path': {
                'type': 'string',
                'description': (
                    'Dot-delimited path into the output schema this evidence '
                    'populates (e.g. "results.total_value", '
                    '"summary.key_finding"). Required for '
                    'add_entry and add_gap.'
                ),
            },
            'value': {
                'description': 'The extracted value (for add_entry)',
            },
            'source': {
                'type': 'string',
                'description': (
                    'Attribution: document ID, cell reference (e.g. "Sheet1!D15"), '
                    'MCP tool name, or file path'
                ),
            },
            'confidence': {
                'type': 'string',
                'enum': ['high', 'medium', 'low'],
                'description': 'Confidence in the extracted value. Default: high.',
            },
            'description': {
                'type': 'string',
                'description': 'What was searched for (required for add_gap)',
            },
            'queries_tried': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Search queries attempted (for add_gap)',
            },
            'document_ref': {
                'type': 'string',
                'description': 'Document ID or file path (for add_document_ref)',
            },
            'url': {
                'type': 'string',
                'description': 'URL to register for citation (for cite_source)',
            },
            'title': {
                'type': 'string',
                'description': 'Title or label for the source (for cite_source)',
            },
            'entries': {
                'type': 'array',
                'description': (
                    'For action="batch" only. Array of evidence operations to '
                    'record in a single call. Each item needs its own "action" '
                    '(add_entry/add_gap/add_document_ref) and relevant fields.'
                ),
                'items': {
                    'type': 'object',
                    'required': ['action'],
                    'properties': {
                        'action': {
                            'type': 'string',
                            'enum': ['add_entry', 'add_gap', 'add_document_ref'],
                        },
                        'field_path': {'type': 'string'},
                        'value': {},
                        'source': {'type': 'string'},
                        'confidence': {
                            'type': 'string',
                            'enum': ['high', 'medium', 'low'],
                        },
                        'description': {'type': 'string'},
                        'queries_tried': {
                            'type': 'array',
                            'items': {'type': 'string'},
                        },
                        'document_ref': {'type': 'string'},
                    },
                },
            },
        },
    },
}

# Scratch pad tool — lets the LLM maintain a free-form markdown workspace

_SCRATCH_PAD_TOOL_NAME = 'scratch_pad'

_SCRATCH_PAD_TOOL_SCHEMA: dict = {
    'name': _SCRATCH_PAD_TOOL_NAME,
    'description': (
        'A lean index for key data points — NOT a full-content store. '
        'Sections: "extracted_values" (numbers, names, dates, IDs, formulas, '
        'references to tool outputs — values only, no prose), '
        '"open_questions" (unresolved questions), "current_hypothesis" '
        '(working theory about the answer), '
        '"search_log" (auto-populated — records every retrieval query, '
        'result count, relevance scores, and document categories; '
        'check this before running new searches to avoid duplicates). '
        'You can also create custom sections.\n'
        'WHAT TO WRITE: Only concrete values you will need later for '
        'calculations, cross-references, or the final answer. Examples: '
        '"Total revenue: $1,234,567", "Client: Acme Corp", '
        '"See round 3 retrieve_internal for breakdown".\n'
        'WHAT NOT TO WRITE: Full paragraphs of extracted text, entire '
        'document contents, verbose summaries. Use search_conversation_history '
        'to recall full tool outputs from earlier rounds.\n'
        'Write key values the same round you discover them. '
        'Persists across re-plan attempts.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': [
                    'write_section',
                    'append_section',
                    'replace_section',
                    'read_section',
                    'read_all',
                ],
                'description': (
                    "write_section: set a section's content (OVERWRITES). "
                    'append_section: ADD text to the end of a section '
                    '(always preserves existing content). '
                    'replace_section: force-OVERWRITE any section (destructive). '
                    'read_section: return content of a specific section. '
                    'read_all: return all sections.'
                ),
            },
            'section': {
                'type': 'string',
                'description': (
                    'Section name. Predefined: "extracted_values", '
                    '"open_questions", "current_hypothesis". '
                    'You can create custom sections by using any name.'
                ),
            },
            'content': {
                'type': 'string',
                'description': (
                    'Content to write or append. Store ONLY key data points: '
                    'dollar amounts, names, dates, IDs, form numbers, '
                    'formulas, short references to tool outputs. '
                    'One line per value. No full paragraphs or document text. '
                    'Required for write_section and append_section actions.'
                ),
            },
        },
    },
}

# Inspect past retrievals — lets the agent look back at previously retrieved
# chunks without guessing workspace file paths or re-issuing queries.

_INSPECT_RETRIEVALS_TOOL_NAME = 'inspect_retrievals'

_INSPECT_RETRIEVALS_TOOL_SCHEMA: dict = {
    'name': _INSPECT_RETRIEVALS_TOOL_NAME,
    'description': (
        'List past retrieval calls in this session with their queries and '
        'chunk previews. Use this instead of python3 to inspect previously '
        'retrieved data. Much cheaper than re-running a retrieval.'
    ),
    'input_schema': {
        'type': 'object',
        'properties': {
            'query_filter': {
                'type': 'string',
                'description': (
                    'Optional keyword to filter retrievals by query text. '
                    'Omit to list all past retrievals.'
                ),
            },
        },
    },
}


# Search conversation history tool — lets the LLM search prior messages

_SEARCH_HISTORY_TOOL_NAME = 'search_conversation_history'

_SEARCH_HISTORY_TOOL_SCHEMA: dict = {
    'name': _SEARCH_HISTORY_TOOL_NAME,
    'description': (
        '[Cost: free — no budget consumed] '
        'Search the full conversation history (all tool calls and results) '
        'using keyword matching. Returns matching messages with context. '
        'This is your PRIMARY way to recall detailed content from earlier '
        'rounds — full document text, retrieval chunks, tool outputs. '
        'Use this instead of re-executing tools or dumping content into '
        'the scratch pad. The scratch pad should hold only lean values; '
        'use this tool to look up the full context behind those values.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['query'],
        'properties': {
            'query': {
                'type': 'string',
                'description': (
                    'Keyword or phrase to search for across conversation messages. '
                    'Case-insensitive.'
                ),
            },
            'step_number': {
                'type': 'integer',
                'description': 'Optional: restrict search to a specific step number.',
            },
            'role': {
                'type': 'string',
                'enum': ['user', 'assistant'],
                'description': 'Optional: restrict search to messages from this role.',
            },
            'tool_name': {
                'type': 'string',
                'description': (
                    'Optional: restrict search to tool_use or tool_result blocks '
                    'involving this tool name.'
                ),
            },
            'summarize': {
                'type': 'boolean',
                'description': (
                    'If true, use a fast LLM to summarize the search results '
                    'instead of returning raw matches. Default: false.'
                ),
            },
        },
    },
}

_HUMAN_INPUT_TOOL_NAME = 'request_human_input'

_HUMAN_INPUT_TOOL_SCHEMA: dict = {
    'name': _HUMAN_INPUT_TOOL_NAME,
    'description': (
        '[Cost: free] Pause execution and ask the human user a clarifying '
        'question. Use this ONLY when you genuinely cannot proceed without '
        'user input — e.g. ambiguous intent, missing required parameters, '
        'or before taking a destructive/irreversible action. The agent will '
        'block until the user responds (or the request times out). The '
        'returned tool result contains the user reply verbatim.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['question'],
        'properties': {
            'question': {
                'type': 'string',
                'description': (
                    'Plain-language question to display to the user. Be '
                    'specific about what is needed.'
                ),
            },
            'options': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Optional set of suggested answers the UI can render as '
                    'buttons. The user may still reply freely.'
                ),
            },
            'context': {
                'type': 'string',
                'description': (
                    'Optional short paragraph explaining why the question is '
                    'being asked, shown above the prompt.'
                ),
            },
            'timeout_seconds': {
                'type': 'integer',
                'description': (
                    'Maximum number of seconds to wait for a reply. Default 300.'
                ),
            },
        },
    },
}

_SUBMIT_OUTPUT_TOOL_NAME = 'submit_output'

_SUBMIT_OUTPUT_TOOL_SCHEMA: dict = {
    'name': _SUBMIT_OUTPUT_TOOL_NAME,
    'description': (
        '[Cost: free] Submit your final answer. This is the ONLY way to '
        'produce output. The tool validates your submission against the '
        'output contract — if validation fails, fix the reported issues '
        'and call again.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['output_text'],
        'properties': {
            'output_text': {
                'type': 'string',
                'description': (
                    'Your complete answer with [N] citation markers for '
                    'every factual claim derived from retrieved sources.'
                ),
            },
            'output_docs': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Document IDs / URIs referenced.',
            },
            'citations': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': (
                    'Leave empty or omit — the harness auto-populates this '
                    'from the citation registry by matching [N] markers in '
                    'output_text. Unused registry entries are removed.'
                ),
            },
            'uncertainty_items': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['location', 'reason', 'description'],
                    'properties': {
                        'location': {
                            'type': 'string',
                            'description': 'Where in output_text the uncertainty appears.',
                        },
                        'reason': {
                            'type': 'string',
                            'enum': [
                                'data_not_found',
                                'conflicting_sources',
                                'unverified_calculation',
                                'statutory_question_unresolved',
                                'low_confidence',
                            ],
                        },
                        'description': {
                            'type': 'string',
                            'description': 'What specifically is uncertain and why.',
                        },
                        'attempted_sources': {
                            'type': 'array',
                            'items': {'type': 'string'},
                            'description': 'Sources checked before flagging.',
                        },
                    },
                },
                'description': (
                    'Structured uncertainty list. Each entry corresponds '
                    'to a [DRAFT — REQUIRES REVIEW] marker in output_text.'
                ),
            },
            'skip_retrieval_justification': {
                'type': 'string',
                'description': (
                    'If the plan requires retrieval calls but you are '
                    'confident you have enough data without them, explain '
                    'why here to override the retrieval floor.'
                ),
            },
        },
    },
}

_INFORMATION_NEEDS_TOOL_NAME = 'information_needs'

_INFORMATION_NEEDS_TOOL_SCHEMA: dict = {
    'name': _INFORMATION_NEEDS_TOOL_NAME,
    'description': (
        '[Cost: free] Track what information you need to find. Declare needs '
        'early, update their status as you search, and resolve them when found. '
        'The submit_output gate REJECTS your output if any need has status '
        '"not_attempted" — you must at least try to find every declared need. '
        'Use mark_not_found with sources_checked if a need is genuinely '
        'unfindable after searching.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['action'],
        'properties': {
            'action': {
                'type': 'string',
                'enum': ['add', 'resolve', 'mark_not_found', 'mark_searching', 'list'],
                'description': (
                    'add: declare a new information need. '
                    'resolve: mark a need as satisfied (provide resolution). '
                    'mark_not_found: mark a need as searched but not found (provide sources_checked). '
                    'mark_searching: mark a need as actively being searched. '
                    'list: show all needs and their status.'
                ),
            },
            'need_id': {
                'type': 'string',
                'description': 'ID of an existing need (required for resolve, mark_not_found, mark_searching).',
            },
            'description': {
                'type': 'string',
                'description': 'What information is needed (required for add).',
            },
            'resolution': {
                'type': 'string',
                'description': 'How the need was resolved — the value or finding (required for resolve).',
            },
            'sources_checked': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Tool names or queries tried before marking not found.',
            },
        },
    },
}

_LOOKUP_SKILL_TOOL_NAME = 'lookup_skill'

_LOOKUP_SKILL_TOOL_SCHEMA: dict = {
    'name': _LOOKUP_SKILL_TOOL_NAME,
    'description': (
        'Discover and PIN skill guidance into your system instructions for the '
        'rest of this execution. Use this when you realize mid-task you need '
        'specific methodology — e.g. tracing numbers in Excel, searching '
        'internal documents, drafting response letters. The returned content '
        'becomes part of your persistent instructions (not just a one-time '
        'tool result), so you can reference it in future rounds without '
        'calling this tool again.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['query'],
        'properties': {
            'query': {
                'type': 'string',
                'description': (
                    'Describe what you need guidance on. Examples: '
                    '"tracing a dollar amount through Excel formulas", '
                    '"searching internal document store for tax returns", '
                    '"drafting a formal response letter to a tax notice"'
                ),
            },
        },
    },
}
