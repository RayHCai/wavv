from __future__ import annotations

import json
import logging
import re
from typing import Any

from pydantic import ValidationError

from app.schemas.types import AgentOutput
from app.services.agent.json_utils import extract_json_object

logger = logging.getLogger(__name__)


class OutputValidationError(ValueError):
    """Raised when agent output does not satisfy :class:`AgentOutput`."""


def _coerce_to_object(output: Any) -> Any:
    """Parse a JSON-encoded string into a dict if possible.

    LLM outputs occasionally arrive as fenced JSON strings; we deserialize
    so :class:`AgentOutput` validation sees a real dict.
    """
    if isinstance(output, str):
        extracted = extract_json_object(output)
        if extracted.startswith(('{', '[')):
            try:
                return json.loads(extracted)
            except (json.JSONDecodeError, ValueError):
                pass
    return output


# Detection-only pattern for verbose source references (no capture groups).
# Used by hard_evaluator's legacy fallback path.
VERBOSE_SOURCE_RE = re.compile(
    r'\(source:\s*chunk\s+[0-9a-fA-F]+'
    r'|Source:\s*chunk_id=[0-9a-fA-F]+'
    r'|\[chunk_id=[0-9a-fA-F]+'
    r'|^citations:\s*\n?\s*\d+:\s*[0-9a-fA-F]',
    re.IGNORECASE | re.MULTILINE,
)

# Metadata fragments that should never appear in user-facing output.
_METADATA_FRAGMENT_RE = re.compile(
    r'(?:'
    r'chunk_id=[0-9a-fA-F]+'
    r'|score=\d+\.\d+'
    r'|section_header=[^\s,)]+'
    r')',
)


def strip_leaked_metadata(output: dict[str, Any]) -> dict[str, Any]:
    """Remove residual chunk metadata fragments from ``output_text``.

    Catches stray ``chunk_id=``, ``score=`` fragments in otherwise-valid
    sentences that weren't part of a recognized citation pattern.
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


# Allowed values for UncertaintyItem.reason (mirrors the Literal in
# app.schemas.types.UncertaintyItem). Kept here so coercion can fall back to a
# safe default when the LLM supplies a free-text reason outside this set.
_ALLOWED_UNCERTAINTY_REASONS = frozenset(
    {
        'data_not_found',
        'conflicting_sources',
        'unverified_calculation',
        'statutory_question_unresolved',
        'low_confidence',
    }
)

# Alternative keys the LLM has been observed to use for the free-text
# description of an uncertainty (instead of the required "description").
_DESCRIPTION_ALIAS_KEYS = ('description', 'gap', 'issue', 'note', 'detail', 'text')


def _coerce_uncertainty_item_dict(item: dict[str, Any]) -> dict[str, Any]:
    """Normalise one uncertainty dict to the UncertaintyItem contract.

    The LLM frequently emits items missing the required ``location`` /
    ``reason`` fields, or puts the explanation under an alias key like
    ``gap``.  We fill the required fields with safe defaults rather than
    discard an otherwise-complete agent answer.
    """
    fixed = dict(item)

    # description (required str) — fall back to a known alias key.
    if not isinstance(fixed.get('description'), str) or not fixed.get('description'):
        for alias in _DESCRIPTION_ALIAS_KEYS:
            value = fixed.get(alias)
            if isinstance(value, str) and value:
                fixed['description'] = value
                break
        else:
            fixed['description'] = ''

    # location (required str) — default to a generic pointer.
    if not isinstance(fixed.get('location'), str) or not fixed.get('location'):
        fixed['location'] = 'output_text'

    # reason (required Literal) — coerce anything off-contract to low_confidence.
    if fixed.get('reason') not in _ALLOWED_UNCERTAINTY_REASONS:
        fixed['reason'] = 'low_confidence'

    return fixed


def _coerce_uncertainty_items(instance: Any) -> Any:
    """Normalise ``uncertainty_items`` to UncertaintyItem-compatible dicts.

    The LLM sometimes emits ``uncertainty_items`` as a flat list of strings,
    or as dicts that omit the required ``location`` / ``reason`` fields (or
    use an alias such as ``gap`` for the description).  We normalise both
    shapes so Pydantic validation doesn't reject an otherwise-valid output —
    losing a completed answer over a formatting nitpick is worse than filling
    the structured fields with safe defaults.
    """
    if not isinstance(instance, dict):
        return instance
    items = instance.get('uncertainty_items')
    if not isinstance(items, list):
        return instance
    coerced: list[Any] = []
    changed = False
    for item in items:
        if isinstance(item, str):
            coerced.append(
                {
                    'location': 'output_text',
                    'reason': 'low_confidence',
                    'description': item,
                }
            )
            changed = True
        elif isinstance(item, dict):
            fixed = _coerce_uncertainty_item_dict(item)
            if fixed != item:
                changed = True
            coerced.append(fixed)
        else:
            coerced.append(item)
    if changed:
        instance = dict(instance, uncertainty_items=coerced)
        logger.info(
            'Coerced %d uncertainty_items to structured dicts',
            sum(1 for i in coerced if isinstance(i, dict) and 'description' in i),
        )
    return instance


def validate_output(output: Any) -> AgentOutput:
    """Validate *output* against the fixed :class:`AgentOutput` Pydantic model.

    Returns the validated :class:`AgentOutput` instance, or raises
    :class:`OutputValidationError` on failure.
    """
    instance = _coerce_to_object(output)
    if instance is None:
        msg = 'Output is None — agent produced no result.'
        raise OutputValidationError(msg)

    instance = _coerce_uncertainty_items(instance)

    try:
        validated = AgentOutput.model_validate(instance)
    except ValidationError as exc:
        msg = f'Output failed AgentOutput validation: {exc}'
        raise OutputValidationError(msg) from exc

    # Advisory citation validation — warns but does not reject
    _validate_citation_markers(validated)
    return validated
