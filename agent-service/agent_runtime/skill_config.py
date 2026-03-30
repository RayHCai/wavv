"""Skill configuration: two-layer defaults + caps.

All execution, planning, and evaluation parameters live in GLOBAL_DEFAULTS
(the single source of truth).  Task-level overrides from the orchestrator
are overlaid onto a copy of GLOBAL_DEFAULTS, then RUNTIME_CAPS clamp every
numeric field to its hard ceiling.

    result = clamp(overlay(GLOBAL_DEFAULTS, task_overrides), RUNTIME_CAPS)
"""

from __future__ import annotations

import logging
from typing import Any

from shared.types import (
    EvaluationConfig,
    ExecutionLimits,
    OutputSchemaConfig,
    PlannerConfig,
    SkillFrontmatter,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Global defaults — the canonical source for every previously hard-coded value
# ---------------------------------------------------------------------------

GLOBAL_DEFAULTS = SkillFrontmatter(
    execution=ExecutionLimits(
        max_tool_rounds=40,
        timeout_seconds=600,
        max_mcp_calls=30,
        context_budget_chars=200_000,
        checkpoint_interval=5,
        tool_result_limit=150_000,
        reasoning_summary_limit=8_000,
        max_tokens=16_384,
        error_circuit_breaker_threshold=5,
        max_unproductive_rounds=5,
    ),
    models={},  # DEFAULT_MODEL_ROUTING in types.py is the global fallback
    evaluation=EvaluationConfig(
        passing_score=7,
        max_eval_retries=2,
    ),
    planner=PlannerConfig(
        plan_max_tokens=1024,
        replan_max_tokens=2048,
        prior_output_truncation=12_000,
    ),
    output_schema=OutputSchemaConfig(),
)

# ---------------------------------------------------------------------------
# Runtime caps — absolute ceilings no override can exceed
# ---------------------------------------------------------------------------

RUNTIME_CAPS: dict[str, int | float] = {
    'execution.max_tool_rounds': 60,
    'execution.timeout_seconds': 1800,
    'execution.max_mcp_calls': 60,
    'execution.context_budget_chars': 300_000,
    'execution.checkpoint_interval': 20,
    'execution.tool_result_limit': 250_000,
    'execution.reasoning_summary_limit': 20_000,
    'execution.max_tokens': 32_768,
    'execution.error_circuit_breaker_threshold': 10,
    'execution.max_unproductive_rounds': 20,
    'evaluation.passing_score': 10,
    'evaluation.max_eval_retries': 5,
    'planner.plan_max_tokens': 8192,
    'planner.replan_max_tokens': 8192,
    'planner.prior_output_truncation': 16_000,
}

# ---------------------------------------------------------------------------
# Merge chain
# ---------------------------------------------------------------------------


def merge_frontmatter(
    *layers: SkillFrontmatter | None,
) -> SkillFrontmatter:
    """Overlay task-level overrides onto GLOBAL_DEFAULTS and clamp with RUNTIME_CAPS.

    *layers* are ordered from **lowest** to **highest** priority.
    The returned SkillFrontmatter has no None values.
    """
    merged = GLOBAL_DEFAULTS.model_copy(deep=True)

    for layer in layers:
        if layer is None:
            continue
        merged = _overlay(merged, layer)

    return _apply_caps(merged)


def _overlay(
    base: SkillFrontmatter,
    override: SkillFrontmatter,
) -> SkillFrontmatter:
    """Overlay non-None / non-empty fields from *override* onto *base*."""
    base_data = base.model_dump()
    override_data = override.model_dump()

    for key, val in override_data.items():
        if isinstance(val, dict):
            # Deep-merge dicts: override individual keys, keep base keys
            base_dict = base_data.get(key)
            if isinstance(base_dict, dict):
                merged_dict = dict(base_dict)
                for k, v in val.items():
                    if v is not None:
                        merged_dict[k] = v
                base_data[key] = merged_dict
            elif _has_non_none(val):
                base_data[key] = val
        elif isinstance(val, list) and val:
            # Non-empty lists: higher layer replaces
            base_data[key] = val
        elif val is not None and not isinstance(val, (dict, list)):
            base_data[key] = val

    return SkillFrontmatter(**base_data)


def _has_non_none(d: dict[str, Any]) -> bool:
    """Return True if *d* contains at least one non-None value."""
    return any(v is not None for v in d.values())


def _apply_caps(fm: SkillFrontmatter) -> SkillFrontmatter:
    """Clamp numeric fields against :data:`RUNTIME_CAPS`."""
    data = fm.model_dump()
    for dotpath, cap in RUNTIME_CAPS.items():
        parts = dotpath.split('.')
        obj: Any = data
        for part in parts[:-1]:
            obj = obj.get(part, {}) if isinstance(obj, dict) else {}
        field = parts[-1]
        if isinstance(obj, dict) and field in obj and obj[field] is not None:
            obj[field] = min(obj[field], cap)
    return SkillFrontmatter(**data)
