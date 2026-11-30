from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

DEFAULT_TIMEOUT_SECS = 60
MAX_OUTPUT_BYTES = 1_024 * 512  # 512 KB

# Directory containing pre-built utilities (excel_structure, excel_helpers, etc.)
# that agent scripts can import via ``from excel_structure import ...``
_TOOLKIT_DIR = str(Path(__file__).resolve().parent)


class PythonToolError(RuntimeError):
    """Raised when script execution is rejected or fails fatally."""


def run_python(
    code: str,
    workdir: str | None = None,
    timeout: int = DEFAULT_TIMEOUT_SECS,
) -> dict:
    """
    Execute *code* as a Python 3 script in a sandboxed subprocess.

    Parameters
    ----------
    code:
        The Python source code to execute.
    workdir:
        Working directory for the script. Uses a temp dir if omitted.
    timeout:
        Max execution time in seconds.

    Returns
    -------
    dict with keys: exit_code, stdout, stderr
    """
    if not code or not code.strip():
        msg = 'Empty code'
        raise PythonToolError(msg)

    if workdir is None:
        workdir = tempfile.mkdtemp(prefix='agent_python_')

    # Ensure the workspace directory exists before writing the script
    Path(workdir).mkdir(parents=True, exist_ok=True)

    # Write code to a temp file so we avoid shell-injection via -c
    script_path = Path(workdir) / '_agent_script.py'
    script_path.write_text(code, encoding='utf-8')

    # Prepend the toolkit directory to PYTHONPATH so agent scripts can
    # ``from excel_structure import ...`` without any extra setup.
    env = os.environ.copy()
    existing = env.get('PYTHONPATH', '')
    env['PYTHONPATH'] = _TOOLKIT_DIR + (os.pathsep + existing if existing else '')

    try:
        proc = subprocess.run(
            ['python3', str(script_path)],
            cwd=workdir,
            capture_output=True,
            timeout=timeout,
            text=True,
            check=False,
            env=env,
        )
    except subprocess.TimeoutExpired as err:
        msg = f'Script timed out after {timeout}s'
        raise PythonToolError(msg) from err

    return {
        'exit_code': proc.returncode,
        'stdout': proc.stdout[:MAX_OUTPUT_BYTES],
        'stderr': proc.stderr[:MAX_OUTPUT_BYTES],
    }


# Anthropic tool schema

TOOL_SCHEMA: dict = {
    'name': 'python3',
    'description': (
        'Execute a Python 3 script. The code is written to a file and run '
        'in a sandboxed subprocess. Returns stdout, stderr, and exit code.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['code'],
        'properties': {
            'code': {
                'type': 'string',
                'description': 'The Python source code to execute.',
            },
            'workdir': {
                'type': 'string',
                'description': 'Working directory for the script (optional).',
            },
        },
    },
}
