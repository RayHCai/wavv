"""JSON parsing utilities — fence stripping and extraction from prose."""

from __future__ import annotations

import json
import re


def strip_json_fences(text: str) -> str:
    """Strip markdown code fences (```json ... ```) if present."""
    cleaned = text.strip()
    cleaned = re.sub(r'^```(?:json)?\s*\n?', '', cleaned)
    cleaned = re.sub(r'\n?```\s*$', '', cleaned)
    return cleaned.strip()


def extract_json_object(text: str) -> str:
    """Extract a JSON object from text that may contain prose, fences, or bare JSON.

    Handles three cases:
    1. Text is entirely a fenced JSON block
    2. Text contains prose followed by a fenced JSON block — extracts the block
    3. Text contains a bare JSON object (possibly after prose) — extracts it

    Returns the extracted/cleaned JSON string (not parsed).
    """
    cleaned = text.strip()

    # Case 1: fences at start/end
    if cleaned.startswith('```'):
        cleaned = re.sub(r'^```(?:json)?\s*\n?', '', cleaned)
        cleaned = re.sub(r'\n?```\s*$', '', cleaned)
        return cleaned.strip()

    # Case 2: prose followed by a fenced JSON block — extract the fenced block
    fence_match = re.search(r'```(?:json)?\s*\n(\{.*?\})\s*\n?```', cleaned, re.DOTALL)
    if fence_match:
        return fence_match.group(1).strip()

    # Case 3: bare JSON object somewhere in the text (prose + JSON)
    # Scan left-to-right so we find the OUTERMOST object first.
    search_start = 0
    best: str | None = None
    while search_start < len(cleaned):
        brace_pos = cleaned.find('{', search_start)
        if brace_pos < 0:
            break
        depth = 0
        in_string = False
        escape_next = False
        end_pos = -1
        for i in range(brace_pos, len(cleaned)):
            ch = cleaned[i]
            if escape_next:
                escape_next = False
                continue
            if ch == '\\' and in_string:
                escape_next = True
                continue
            if ch == '"' and not escape_next:
                in_string = not in_string
                continue
            if in_string:
                continue
            if ch == '{':
                depth += 1
            elif ch == '}':
                depth -= 1
                if depth == 0:
                    end_pos = i
                    break
        if end_pos > 0:
            candidate = cleaned[brace_pos : end_pos + 1]
            try:
                json.loads(candidate)
            except (ValueError, TypeError):
                pass
            else:
                if best is None or len(candidate) > len(best):
                    return candidate
        search_start = brace_pos + 1

    if best is not None:
        return best

    return cleaned
