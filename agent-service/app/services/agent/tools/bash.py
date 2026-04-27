from __future__ import annotations

import re
import shlex
import subprocess
import tempfile
from pathlib import Path

# Configuration

ALLOWED_COMMANDS: set[str] = {
    'python3',
    'python',
    'pip',
    'ls',
    'cat',
    'head',
    'tail',
    'wc',
    'grep',
    'awk',
    'sed',
    'echo',
    'printf',
    'date',
    'jq',
    'curl',  # curl allowed but sandboxed network should block real calls
}

# Shell operators that require sh -c for proper handling
_SHELL_OPERATORS = re.compile(r'[|;&><]')

DEFAULT_TIMEOUT_SECS = 30
MAX_OUTPUT_BYTES = 1_024 * 64  # 64 KB


class BashToolError(RuntimeError):
    """Raised when a command is rejected or fails fatally."""


def _validate_pipeline_commands(command: str) -> None:
    """Validate that every command in a pipeline uses allowed executables.

    Splits on ``|``, ``;``, ``&&``, ``||`` and checks each segment.
    """
    # Split on shell operators to get individual commands
    segments = re.split(r'\|{1,2}|&&|;', command)
    for raw_segment in segments:
        segment = raw_segment.strip()
        if not segment:
            continue
        try:
            seg_tokens = shlex.split(segment)
        except ValueError:
            continue  # let the shell handle malformed quotes
        if not seg_tokens:
            continue
        executable = Path(seg_tokens[0]).name
        if executable not in ALLOWED_COMMANDS:
            msg = (
                f'Command {executable!r} in pipeline is not in the allow-list. '
                f'Allowed: {sorted(ALLOWED_COMMANDS)}'
            )
            raise BashToolError(msg)


# Tool


def run_command(
    command: str,
    workdir: str | None = None,
    timeout: int = DEFAULT_TIMEOUT_SECS,
) -> dict:
    """
    Run *command* in a sandboxed subprocess.

    Supports simple commands and shell pipelines (``|``, ``&&``, ``;``).
    All executables in a pipeline are validated against the allow-list.

    Returns
    -------
    dict with keys: exit_code, stdout, stderr
    """
    if not command or not command.strip():
        msg = 'Empty command'
        raise BashToolError(msg)

    # Use a temp directory if no workdir specified
    if workdir is None:
        workdir = tempfile.mkdtemp(prefix='agent_task_')

    # Detect shell operators — if present, run through sh -c
    if _SHELL_OPERATORS.search(command):
        _validate_pipeline_commands(command)
        try:
            proc = subprocess.run(
                ['sh', '-c', command],
                cwd=workdir,
                capture_output=True,
                timeout=timeout,
                text=True,
                check=False,
            )
        except subprocess.TimeoutExpired as err:
            msg = f'Command timed out after {timeout}s: {command!r}'
            raise BashToolError(msg) from err
    else:
        tokens = shlex.split(command)
        if not tokens:
            msg = 'Empty command'
            raise BashToolError(msg)

        executable = Path(tokens[0]).name
        if executable not in ALLOWED_COMMANDS:
            msg = (
                f'Command {executable!r} is not in the allow-list. '
                f'Allowed: {sorted(ALLOWED_COMMANDS)}'
            )
            raise BashToolError(msg)

        try:
            proc = subprocess.run(
                tokens,
                cwd=workdir,
                capture_output=True,
                timeout=timeout,
                text=True,
                check=False,
            )
        except subprocess.TimeoutExpired as err:
            msg = f'Command timed out after {timeout}s: {command!r}'
            raise BashToolError(msg) from err

    return {
        'exit_code': proc.returncode,
        'stdout': proc.stdout[:MAX_OUTPUT_BYTES],
        'stderr': proc.stderr[:MAX_OUTPUT_BYTES],
    }


# Anthropic tool schema (used when registering with the agent)

TOOL_SCHEMA: dict = {
    'name': 'bash',
    'description': (
        'Run a shell command in a sandboxed environment. '
        'Only allow-listed executables are permitted.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['command'],
        'properties': {
            'command': {
                'type': 'string',
                'description': 'The shell command to execute.',
            },
            'workdir': {
                'type': 'string',
                'description': 'Working directory for the command (optional).',
            },
        },
    },
}
