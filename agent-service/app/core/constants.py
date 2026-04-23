# Model name constants (single source of truth)
class ModelName:
    HAIKU = 'claude-haiku-4-5-20251001'
    SONNET = 'claude-sonnet-4-6'


# Tool names (used in allowed_tools lists)
class ToolName:
    BASH = 'bash'
    PYTHON = 'python3'
    DOWNLOAD = 'download_file'
    EXCEL_INSPECT = 'excel_inspect'
    EXCEL_READ_RANGE = 'excel_read_range'
    FILE_EXCEL = 'file_excel'
    FILE_WORD = 'file_word'
    FILE_PDF = 'file_pdf'
    MCP_CLIENT = 'mcp_client'
    SPAWN_SUB_AGENT = 'spawn_sub_agent'
    SPAWN_SUB_AGENTS = 'spawn_sub_agents'
    HTTP_CALL = 'http_call'
    WEB_SEARCH = 'web_search'
    WEB_FETCH = 'web_fetch'
    SITE_TRAVERSE = 'site_traverse'
    HUMAN_INPUT = 'request_human_input'
    UPLOAD_DOCUMENT = 'upload_document'


# Task status values
class TaskStatus:
    PENDING = 'pending'
    COMPLETED = 'completed'
    PARTIAL = 'partial'
    FAILED = 'failed'
    FAILED_EVALUATION = 'failed_evaluation'


# Shared truncation thresholds for LLM prompt construction
class TruncationLimit:
    OUTPUT_JSON_LARGE = 15_000  # soft_evaluator: full output JSON
    OUTPUT_JSON_MEDIUM = 10_000  # output_refiner critique: output JSON
    SCRATCH_PAD_COMPACT = 8_000  # soft_evaluator: scratch pad summary
    EXTRACTED_VALUES = 5_000  # output_refiner revise: extracted values
    PREVIOUS_OUTPUT = 12_000  # planner replan: previous output
    TASK_DESC_CRITIQUE = 1_000  # output_refiner: task description
    TASK_DESC_CHECKPOINT = 500  # checkpoint_evaluator: task description
    CHECKPOINT_FIELD = 300  # checkpoint_evaluator: open_qs/hypothesis


# Redis key constants (shared between orchestrator and agent-runtime)
QUEUE_KEY = 'wavv:tasks'
RESULT_KEY_PREFIX = 'wavv:result:'
STATUS_KEY_PREFIX = 'wavv:status:'
RESULT_TTL = 86_400  # seconds (24 h)
STATUS_TTL = 86_400  # seconds (24 h)
