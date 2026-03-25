"""Skill configuration: merge chain.

Merge precedence (highest wins)::

    runtime caps  >  task-level overrides  >  global defaults

Global defaults mirror the hard-coded constants that were previously scattered
across executor.py, planner.py, evaluator.py, etc.  Runtime caps are hard
ceilings that no override can exceed.
"""

from __future__ import annotations

import logging
from typing import Any

from shared.types import (
    EvaluationConfig,
    ExecutionLimits,
    NudgeConfig,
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
        max_tool_rounds=35,
        timeout_seconds=600,
        max_mcp_calls=30,
        max_query_tool_calls=10,
        context_budget_chars=150_000,
        checkpoint_interval=5,
        tool_result_limit=100_000,
        reasoning_summary_limit=8_000,
        max_tokens=16_384,
    ),
    models={},  # DEFAULT_MODEL_ROUTING in types.py is the global fallback
    evaluation=EvaluationConfig(
        passing_score=7,
        max_eval_retries=2,
    ),
    planner=PlannerConfig(
        plan_max_tokens=1024,
        replan_max_tokens=2048,
        prior_output_truncation=4000,
        plan_min_length=100,
        plan_min_words=20,
    ),
    nudge=NudgeConfig(
        output_threshold=15,
        repetition_window=4,
        repetition_count=3,
        cooldown=3,
        dedup_mode='moderate',
    ),
    output_schema=OutputSchemaConfig(),
)

# ---------------------------------------------------------------------------
# Runtime caps — absolute ceilings no override can exceed
# ---------------------------------------------------------------------------

RUNTIME_CAPS: dict[str, int | float] = {
    'execution.max_tool_rounds': 50,
    'execution.timeout_seconds': 1800,
    'execution.max_mcp_calls': 60,
    'execution.max_query_tool_calls': 30,
    'execution.context_budget_chars': 300_000,
    'execution.checkpoint_interval': 20,
    'execution.tool_result_limit': 200_000,
    'execution.reasoning_summary_limit': 20_000,
    'execution.max_tokens': 32_768,
    'evaluation.passing_score': 10,
    'evaluation.max_eval_retries': 5,
    'planner.plan_max_tokens': 8192,
    'planner.replan_max_tokens': 8192,
    'planner.prior_output_truncation': 16_000,
    'nudge.output_threshold': 40,
    'nudge.repetition_window': 10,
    'nudge.repetition_count': 10,
    'nudge.cooldown': 10,
    'mcp.poll_initial_delay': 60.0,
    'mcp.poll_max_delay': 120.0,
    'mcp.poll_timeout': 600.0,
}

# ---------------------------------------------------------------------------
# Merge chain
# ---------------------------------------------------------------------------


def merge_frontmatter(
    *layers: SkillFrontmatter | None,
) -> SkillFrontmatter:
    """Merge multiple config layers using last-non-None-wins.

    *layers* are ordered from **lowest** to **highest** priority.
    The result is clamped against :data:`RUNTIME_CAPS`.

    Typical call::

        merged = merge_frontmatter(task_level_overrides)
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


def resolve_value(
    frontmatter: SkillFrontmatter | None,
    dotpath: str,
    default: Any,
) -> Any:
    """Read a single value from a merged config, falling back to *default*.

    ``dotpath`` uses dot notation, e.g. ``"execution.max_tool_rounds"``.
    """
    if frontmatter is None:
        return default
    obj: Any = frontmatter
    for part in dotpath.split('.'):
        obj = obj.get(part) if isinstance(obj, dict) else getattr(obj, part, None)
        if obj is None:
            return default
    return obj
