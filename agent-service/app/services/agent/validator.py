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
# DEPRECATED: The patterns and normalize_citations() below are superseded by
# the harness-driven CitationRegistry (executor/citation_registry.py), which
# assigns [N] markers before the LLM sees chunk content.  Retained as a
# fallback for hard_evaluator's legacy code path.  Remove once telemetry
# confirms zero usage of normalize_citations().
# ---------------------------------------------------------------------------

# Detection-only pattern for verbose source references (no capture groups).
# Used by hard_evaluator's legacy fallback path.
VERBOSE_SOURCE_RE = re.compile(
    r'\(source:\s*chunk\s+[0-9a-fA-F]+'
    r'|Source:\s*chunk_id=[0-9a-fA-F]+'
    r'|\[chunk_id=[0-9a-fA-F]+'
    r'|^citations:\s*\n?\s*\d+:\s*[0-9a-fA-F]',
    re.IGNORECASE | re.MULTILINE,
)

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

# Matches chunk header metadata leaked by the LLM into output_text.
# Two forms:
#   Source: chunk_id=abc123, doc=file.pdf, section=Intro, score=0.95
#   [chunk_id=abc123 | doc=file.pdf | section=Intro]
_CHUNK_HEADER_INLINE_RE = re.compile(
    r'(?:'
    r'Source:\s*chunk_id=([0-9a-fA-F]+)[^\n]*'  # "Source: chunk_id=abc, ..."
    r'|'
    r'\[chunk_id=([0-9a-fA-F]+)[^\]]*\]'  # "[chunk_id=abc | doc=...]"
    r')',
    re.IGNORECASE,
)

# Matches a trailing "citations:" block at the end of output_text.
# E.g.:
#   citations: 1: 848e046d (Acme VA Memo, section: Introduction)
#              2: abc12345 (Form 1120.pdf)
_TRAILING_CITATIONS_BLOCK_RE = re.compile(
    r'\n*citations:\s*\n?'  # "citations:" header
    r'(?:\s*\d+:\s*[^\n]+\n?)+',  # one or more "N: source_id (...)" lines
    re.IGNORECASE,
)

# Metadata fragments that should never appear in user-facing output.
_METADATA_FRAGMENT_RE = re.compile(
    r'(?:'
    r'chunk_id=[0-9a-fA-F]+'
    r'|score=\d+\.\d+'
    r'|section_header=[^\s,)]+'
    r')',
)


def normalize_citations(output: dict[str, Any]) -> dict[str, Any]:
    """Convert verbose inline source references to ``[N]`` citation markers.

    .. deprecated::
        Superseded by ``CitationRegistry.finalize()``.  This function is
        retained only as a fallback.  A warning is logged on every call so
        we can track and eventually remove it.
    """
    logger.warning(
        'normalize_citations() invoked — this codepath is deprecated; '
        'the citation registry should handle normalization'
    )
    output_text = output.get('output_text', '')
    if not isinstance(output_text, str):
        return output

    # Check if [N] markers already present — if so, skip normalization
    existing_markers = re.findall(r'\[(\d+)\]', output_text)
    existing_citations = output.get('citations', [])
    if existing_markers and existing_citations:
        return output

    # ---- Phase 1: Strip trailing citation blocks ----
    # These are never useful in the final output; extract chunk IDs first.
    trailing_chunk_ids: list[str] = []
    trailing_match = _TRAILING_CITATIONS_BLOCK_RE.search(output_text)
    if trailing_match:
        # Extract chunk IDs from the trailing block before removing it
        for line in trailing_match.group().split('\n'):
            id_match = re.search(r'\d+:\s*([0-9a-fA-F]{8,})', line)
            if id_match:
                trailing_chunk_ids.append(id_match.group(1))
        output_text = _TRAILING_CITATIONS_BLOCK_RE.sub('', output_text).rstrip()

    # ---- Phase 2: Collect all verbose source references ----
    chunk_matches = list(_VERBOSE_SOURCE_PATTERN.finditer(output_text))
    url_matches = list(_VERBOSE_URL_PATTERN.finditer(output_text))
    header_matches = list(_CHUNK_HEADER_INLINE_RE.finditer(output_text))

    if (
        not chunk_matches
        and not url_matches
        and not header_matches
        and not trailing_chunk_ids
    ):
        return output

    # Build citation mapping: source_id -> citation number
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

    # Register trailing block chunk IDs (they won't get [N] markers since
    # the block is already stripped, but they enter the citations array so
    # _enrich_citations can create CitationPayload rows for them).
    for cid in trailing_chunk_ids:
        _get_or_assign(cid)

    # Process all inline matches in reverse order (so string indices stay valid)
    all_matches: list[tuple[int, int, str]] = []  # (start, end, source_id)

    for m in chunk_matches:
        chunk_id = m.group(1)
        all_matches.append((m.start(), m.end(), chunk_id))

    for m in url_matches:
        url = m.group(1)
        all_matches.append((m.start(), m.end(), url))

    for m in header_matches:
        # group(1) for "Source:" form, group(2) for "[chunk_id=...]" form
        chunk_id = m.group(1) or m.group(2)
        all_matches.append((m.start(), m.end(), chunk_id))

    # Sort by position descending so replacements don't shift indices
    all_matches.sort(key=lambda x: x[0], reverse=True)

    new_text = output_text
    for start, end, source_id in all_matches:
        num = _get_or_assign(source_id)
        new_text = new_text[:start] + f'[{num}]' + new_text[end:]

    output = dict(output)  # shallow copy
    output['output_text'] = new_text
    output['citations'] = citations

    total_converted = len(all_matches) + len(trailing_chunk_ids)
    logger.info(
        'Citation normalizer: converted %d verbose source ref(s) to [N] markers '
        '(%d inline, %d from trailing block)',
        total_converted,
        len(all_matches),
        len(trailing_chunk_ids),
    )
    return output


def strip_leaked_metadata(output: dict[str, Any]) -> dict[str, Any]:
    """Remove residual chunk metadata fragments from ``output_text``.

    Run AFTER :func:`normalize_citations` to catch any metadata that wasn't
    part of a recognized citation pattern (e.g. stray ``chunk_id=``,
    ``score=`` fragments in otherwise-valid sentences).
    """
    text = output.get('output_text', '')
    if not isinstance(text, str):
        return output

    if not _METADATA_FRAGMENT_RE.search(text):
        return output

    cleaned_lines: list[str] = []
    for line in text.split('\n'):
        metadata_matches = _METADATA_FRAGMENT_RE.findall(line)
        # Lines with 2+ metadata fragments are likely pure metadata dumps
        if len(metadata_matches) >= 2:  # noqa: PLR2004
            continue
        # Remove individual metadata fragments within otherwise-good lines
        cleaned = _METADATA_FRAGMENT_RE.sub('', line).strip()
        # Clean up resulting double-spaces and orphaned punctuation
        cleaned = re.sub(r'\s{2,}', ' ', cleaned)
        cleaned = re.sub(r',\s*,', ',', cleaned)
        if cleaned and cleaned not in (',', '.', ';'):
            cleaned_lines.append(cleaned)

    output = dict(output)
    output['output_text'] = '\n'.join(cleaned_lines)

    logger.info('strip_leaked_metadata: cleaned residual metadata fragments')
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
