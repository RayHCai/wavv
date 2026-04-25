from __future__ import annotations

import json
import logging
import re
from typing import Any

from pydantic import ValidationError

from app.schemas.types import AgentOutput, SkillConfig
from app.services.agent.json_utils import strip_json_fences

logger = logging.getLogger(__name__)


class OutputValidationError(ValueError):
    """Raised when agent output does not satisfy :class:`AgentOutput`."""


def _coerce_to_object(output: Any) -> Any:
    """Parse a JSON-encoded string into a dict if possible.

    LLM outputs occasionally arrive as fenced JSON strings; we deserialize
    so :class:`AgentOutput` validation sees a real dict.
    """
    if isinstance(output, str):
        stripped = strip_json_fences(output)
        if stripped.startswith(('{', '[')):
            try:
                return json.loads(stripped)
            except (json.JSONDecodeError, ValueError):
                pass
    return output


# ---------------------------------------------------------------------------
# Citation normalizer
# ---------------------------------------------------------------------------

# Detection-only pattern for verbose source references (no capture groups).
# Shared with hard_evaluator for citation integrity checks.
VERBOSE_SOURCE_RE = re.compile(r'\(source:\s*chunk\s+[0-9a-fA-F]+')

# Full pattern with capture groups for citation normalization.
# Matches verbose inline source references like:
#   (source: chunk abc123, doc xyz, file "name.pdf")
#   (source: chunk abc123, doc xyz)
#   (source: chunk abc123)
_VERBOSE_SOURCE_PATTERN = re.compile(
    r'\(source:\s*chunk\s+([0-9a-fA-F]+)'  # chunk ID (capture group 1)
    r'(?:,\s*doc\s+(\S+))?'  # optional doc ID (capture group 2)
    r'(?:,\s*file\s*"([^"]*)")?'  # optional file name (capture group 3)
    r'\)',
)

# Matches bare URL source references like:
#   (source: https://example.com/page)
_VERBOSE_URL_PATTERN = re.compile(
    r'\(source:\s*(https?://[^\s)]+)\)',
)


def normalize_citations(output: dict[str, Any]) -> dict[str, Any]:
    """Convert verbose inline source references to ``[N]`` citation markers.

    Detects patterns like ``(source: chunk abc, doc xyz, file "f.pdf")``
    and replaces them with ``[N]``, populating the ``citations`` array.

    If the output already uses ``[N]`` markers correctly, returns it unchanged.
    """
    output_text = output.get('output_text', '')
    if not isinstance(output_text, str):
        return output

    # Check if [N] markers already present — if so, skip normalization
    existing_markers = re.findall(r'\[(\d+)\]', output_text)
    existing_citations = output.get('citations', [])
    if existing_markers and existing_citations:
        return output

    # Collect all verbose source references
    chunk_matches = list(_VERBOSE_SOURCE_PATTERN.finditer(output_text))
    url_matches = list(_VERBOSE_URL_PATTERN.finditer(output_text))

    if not chunk_matches and not url_matches:
        return output

    # Build citation mapping: source_id → citation number
    source_to_num: dict[str, int] = {}
    citations: list[str] = list(existing_citations)  # preserve any existing
    next_num = len(citations) + 1

    def _get_or_assign(source_id: str) -> int:
        nonlocal next_num
        if source_id in source_to_num:
            return source_to_num[source_id]
        num = next_num
        source_to_num[source_id] = num
        citations.append(source_id)
        next_num += 1
        return num

    # Process all matches in reverse order (so string indices stay valid)
    all_matches: list[tuple[int, int, str]] = []  # (start, end, source_id)

    for m in chunk_matches:
        chunk_id = m.group(1)
        all_matches.append((m.start(), m.end(), chunk_id))

    for m in url_matches:
        url = m.group(1)
        all_matches.append((m.start(), m.end(), url))

    # Sort by position descending so replacements don't shift indices
    all_matches.sort(key=lambda x: x[0], reverse=True)

    new_text = output_text
    for start, end, source_id in all_matches:
        num = _get_or_assign(source_id)
        new_text = new_text[:start] + f'[{num}]' + new_text[end:]

    output = dict(output)  # shallow copy
    output['output_text'] = new_text
    output['citations'] = citations

    logger.info(
        'Citation normalizer: converted %d verbose source ref(s) to [N] markers',
        len(all_matches),
    )
    return output


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def _validate_citation_markers(output: AgentOutput) -> None:
    """Warn if ``[N]`` markers in output_text don't resolve to citations.

    This is advisory — it logs warnings rather than raising, so the agent
    still produces output even with broken citations.  The warnings feed
    into observability so we can track citation quality over time.
    """
    markers = {int(m) for m in re.findall(r'\[(\d+)\]', output.output_text)}
    for n in sorted(markers):
        idx = n - 1
        if idx < 0 or idx >= len(output.citations):
            logger.warning(
                'Citation marker [%d] has no corresponding entry in citations '
                'array (length=%d)',
                n,
                len(output.citations),
            )
        elif not output.citations[idx]:
            logger.warning(
                'Citation marker [%d] references an empty citations entry', n
            )


def validate_output(output: Any, skill: SkillConfig) -> AgentOutput:  # noqa: ARG001
    """Validate *output* against the fixed :class:`AgentOutput` Pydantic model.

    The ``skill`` argument is kept for backwards compatibility with the
    lifecycle call site but is unused — every task share the same output
    contract.

    Returns the validated :class:`AgentOutput` instance, or raises
    :class:`OutputValidationError` on failure.
    """
    instance = _coerce_to_object(output)
    if instance is None:
        msg = 'Output is None — agent produced no result.'
        raise OutputValidationError(msg)

    try:
        validated = AgentOutput.model_validate(instance)
    except ValidationError as exc:
        msg = f'Output failed AgentOutput validation: {exc}'
        raise OutputValidationError(msg) from exc

    # Advisory citation validation — warns but does not reject
    _validate_citation_markers(validated)
    return validated
