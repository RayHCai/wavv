MAX_LLM_CALLS_CEILING = 500  # absolute safety cap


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
    FAILED_EVALUATION = 'failed_evaluation'
