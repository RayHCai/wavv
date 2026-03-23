from enum import StrEnum


# Complexity levels (drives model routing)
class Complexity(StrEnum):
    LOW = 'low'
    MEDIUM = 'medium'
    HIGH = 'high'


# LLM call budget — complexity multipliers applied to SkillConfig.max_llm_calls
COMPLEXITY_BUDGET_MULTIPLIERS: dict[str, float] = {
    Complexity.LOW: 5.0,
    Complexity.MEDIUM: 10.0,
    Complexity.HIGH: 20.0,
}
MAX_LLM_CALLS_CEILING = 500  # absolute safety cap regardless of skill/complexity


# Tool names (used in allowed_tools lists)
class ToolName:
    BASH = 'bash'
    PYTHON = 'python3'
    DOWNLOAD = 'download_file'
    EXTRACT_EXCEL = 'extract_excel_data'
    FILE_EXCEL = 'file_excel'
    FILE_WORD = 'file_word'
    FILE_PDF = 'file_pdf'
    MCP_CLIENT = 'mcp_client'
    SPAWN_SUB_AGENT = 'spawn_sub_agent'


# Task queue settings
TASK_QUEUE_NAME = 'agent_tasks'
TASK_RESULT_TTL_SECS = 3600  # how long to keep results in store


# Task status values
class TaskStatus:
    PENDING = 'pending'
    RUNNING = 'running'
    COMPLETED = 'completed'
    FAILED = 'failed'
