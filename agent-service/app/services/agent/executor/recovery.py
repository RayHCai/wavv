from __future__ import annotations

import json
import logging
from typing import Any

from app.core.constants import ModelName
from app.schemas.types import CallBudget, StructuredScratchPad
from app.services.agent.json_utils import extract_json_object
from app.services.agent.llm_utils import (
    extract_text,
    has_budget,
    system_with_cache,
    traced_llm_call,
)
from app.services.agent.observability import AgentTracer

from .evidence import _build_output_from_scratch_pad, _extract_recent_tool_results

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# JSON helpers
# ---------------------------------------------------------------------------


def _is_valid_json(text: str) -> bool:
    """Return True if *text* (possibly wrapped in markdown fences) is a valid JSON object."""
    cleaned = extract_json_object(text)
    if not cleaned.startswith('{'):
        return False
    try:
        json.loads(cleaned)
    except (ValueError, TypeError):
        return False
    else:
        return True


def _recover_json_output(  # noqa: PLR0911
    raw_text: Any,
    *,
    output_schema: dict | None = None,
    call_budget: CallBudget | None = None,
    tracer: AgentTracer | None = None,
    scratch_pad: StructuredScratchPad | None = None,
    messages: list[dict] | None = None,
) -> dict | None:
    """Multi-stage JSON output recovery pipeline.

    Stages:
    1. Already a dict — return directly
    2. Parse as raw JSON string
    3. Strip fenced code blocks and parse
    3b. Build output from scratch pad extracted values (if available)
    4. One Haiku LLM call to reformat (last resort, enriched with
       scratch pad summary and recent tool results)

    Returns a non-empty dict or ``None``.
    """
    if isinstance(raw_text, dict) and raw_text:
        return raw_text

    if not isinstance(raw_text, str) or not raw_text.strip():
        # Even with no raw text, try scratch pad extraction
        if scratch_pad is not None and scratch_pad.extracted_values_count() > 0:
            sp_output = _build_output_from_scratch_pad(scratch_pad)
            if sp_output:
                logger.info('Output recovered from scratch pad (no raw text)')
                return sp_output
        return None

    text = raw_text.strip()

    # Stage 2: direct JSON parse
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict) and parsed:
            return parsed
    except (ValueError, TypeError):
        pass

    # Stage 3: strip fences and parse
    cleaned = extract_json_object(text)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict) and parsed:
            return parsed
    except (ValueError, TypeError):
        pass

    # Stage 3b: build output from scratch pad extracted values
    if scratch_pad is not None and scratch_pad.extracted_values_count() > 0:
        sp_output = _build_output_from_scratch_pad(scratch_pad)
        if sp_output:
            logger.info('Output recovered from scratch pad extracted values')
            return sp_output

    # Stage 4: LLM reformat (one cheap Haiku call)
    # Enrich input with scratch pad summary and recent tool results
    if has_budget(call_budget, 1):
        try:
            schema_hint = ''
            if output_schema:
                required = output_schema.get('required', [])
                schema_hint = f'\n\nRequired fields: {required}'

            # Build enriched context for Haiku
            reformat_parts = []
            reformat_parts.append(f'Agent last message:\n{text[:4000]}')

            if scratch_pad is not None:
                sp_compact = scratch_pad.to_compact_summary(max_chars=3000)
                if sp_compact and sp_compact != '(empty)':
                    reformat_parts.append(
                        f'Agent scratch pad (working notes):\n{sp_compact}'
                    )

            if messages:
                recent_tool_results = _extract_recent_tool_results(messages, limit=3)
                if recent_tool_results:
                    reformat_parts.append(
                        f'Recent tool results:\n{recent_tool_results[:3000]}'
                    )

            enriched_input = '\n\n---\n\n'.join(reformat_parts)

            reformat_response = traced_llm_call(
                model=ModelName.HAIKU,
                max_tokens=2048,
                messages=[{'role': 'user', 'content': enriched_input[:8000]}],
                system=system_with_cache(
                    'Extract the structured data from the following agent '
                    'output and return it as a valid JSON object with these '
                    'fields: "output_text" (string, the answer), "output_docs" '
                    '(string array, document IDs referenced), '
                    '"uncertainty_items" (array, empty if none). '
                    'Do NOT include a "citations" field — the harness '
                    'populates it automatically from the citation registry. '
                    'Use ALL available context (agent message, scratch pad '
                    'notes, and tool results) to populate the output fields. '
                    'Return ONLY the JSON object, no commentary.' + schema_hint
                ),
                call_budget=call_budget,
                tracer=tracer,
                trace_name='output-recovery-reformat',
            )

            reformatted = extract_json_object(extract_text(reformat_response))
            try:
                parsed = json.loads(reformatted)
                if isinstance(parsed, dict) and parsed:
                    logger.info('Output recovered via LLM reformat')
                    return parsed
            except (ValueError, TypeError):
                pass
        except (
            Exception
        ):  # Broad catch intentional: LLM calls can raise varied exceptions
            logger.warning('LLM output recovery failed', exc_info=True)

    return None


# Default values for all AgentOutput fields — used to fill in missing keys
# after any recovery path so the output dict always matches the contract.
_OUTPUT_DEFAULTS: dict[str, Any] = {
    'output_text': '',
    'output_docs': [],
    'citations': [],
    'uncertainty_items': [],
}


def ensure_output_defaults(output: dict[str, Any]) -> dict[str, Any]:
    """Fill in missing AgentOutput fields with defaults.

    Called after any recovery path to guarantee the output dict has all
    fields the ``AgentOutput`` contract requires.  Existing non-None values
    are preserved.
    """
    for key, default in _OUTPUT_DEFAULTS.items():
        if key not in output:
            output[key] = default
    return output
