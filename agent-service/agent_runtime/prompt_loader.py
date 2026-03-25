"""Load versioned system prompts from markdown files.

System prompts live in ``agent_runtime/skills/system/*.md``.  Each file
is a plain markdown document.  This module provides a cached loader so
prompts are read from disk once and reused.
"""

from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path

logger = logging.getLogger(__name__)

_SYSTEM_PROMPT_DIR = Path(__file__).parent / 'skills' / 'system'


@lru_cache(maxsize=32)
def load_prompt(name: str) -> str:
    """Load a system prompt by name (without ``.md`` extension).

    Returns the file contents stripped of leading/trailing whitespace.
    Raises ``FileNotFoundError`` if the prompt file is missing.
    """
    path = _SYSTEM_PROMPT_DIR / f'{name}.md'
    text = path.read_text(encoding='utf-8').strip()
    logger.debug('Loaded system prompt %r (%d chars)', name, len(text))
    return text
