from __future__ import annotations

import json
import re
from typing import Any

import jsonschema

from shared.types import SkillConfig


class OutputValidationError(ValueError):
    """Raised when agent output does not satisfy the skill's output schema."""


def _strip_json_fences(text: str) -> str:
    """Strip markdown code fences (```json ... ```) if present."""
    cleaned = text.strip()
    cleaned = re.sub(r'^```(?:json)?\s*\n?', '', cleaned)
    cleaned = re.sub(r'\n?```\s*$', '', cleaned)
    return cleaned.strip()


def _coerce_to_object(output: Any) -> Any:
    """If *output* is a JSON string representing an object/array, parse it.

    Handles markdown code fences that LLMs commonly wrap around JSON.
    jsonschema validates Python types, so a JSON-encoded string like
    '{"key": "value"}' would fail a ``type: object`` check unless we
    deserialize it first.
    """
    if isinstance(output, str):
        stripped = _strip_json_fences(output)
        if stripped.startswith(('{', '[')):
            try:
                return json.loads(stripped)
            except (json.JSONDecodeError, ValueError):
                pass
    return output


def validate_output(output: Any, skill: SkillConfig) -> None:
    """
    Validate *output* against the JSON Schema defined in *skill.output_schema*.
    Validates against the dynamically generated schema from the metrics
    generator.  Skips validation if the skill carries an empty output_schema.

    Raises OutputValidationError if validation fails.
    """
    schema = skill.output_schema
    if not schema:
        return  # no schema defined — skip validation

    instance = _coerce_to_object(output)

    try:
        jsonschema.validate(instance=instance, schema=schema)
    except jsonschema.ValidationError as exc:
        msg = (
            f'Output failed schema validation: '
            f'{exc.message} (path: {list(exc.absolute_path)})'
        )
        raise OutputValidationError(msg) from exc
