"""DAG-based step scheduler.

Identifies steps whose dependencies are all satisfied and dispatches
them concurrently.  Falls back to sequential execution when all steps
form a linear chain (``is_linear() == True``).
"""

from __future__ import annotations

import logging

from shared.types import PlanStep, StepResult

logger = logging.getLogger(__name__)


class StepDAG:
    """Tracks step dependency graph and completion state."""

    def __init__(self, steps: list[PlanStep]) -> None:
        self._steps: dict[int, PlanStep] = {s.step_number: s for s in steps}
        self._completed: set[int] = set()
        self._results: dict[int, StepResult] = {}

    # ------------------------------------------------------------------
    # Queries
    # ------------------------------------------------------------------

    def ready_steps(self) -> list[PlanStep]:
        """Return steps whose dependencies are all satisfied and haven't run."""
        ready: list[PlanStep] = []
        for sn, step in self._steps.items():
            if sn in self._completed:
                continue
            if all(d in self._completed for d in step.depends_on):
                ready.append(step)
        # Sort by step_number for deterministic ordering
        ready.sort(key=lambda s: s.step_number)
        return ready

    def is_linear(self) -> bool:
        """Return True if the graph is a simple linear chain.

        A linear chain means no step has more than one *in-edge* (i.e.
        is depended upon by at most one other step) AND no two steps
        share the same set of dependencies (which would make them
        parallelizable).  Equivalently: every ``ready_steps()`` call
        during execution would return exactly one step.
        """
        # Quick check: if any step has zero dependencies while another
        # step also has zero dependencies, they could run in parallel.
        zero_dep_count = sum(1 for s in self._steps.values() if not s.depends_on)
        if zero_dep_count > 1:
            return False

        # Check if any two non-root steps share exactly the same
        # dependency set (they would be parallel).
        seen_dep_sets: set[frozenset[int]] = set()
        for s in self._steps.values():
            if not s.depends_on:
                continue
            dep_set = frozenset(s.depends_on)
            if dep_set in seen_dep_sets:
                return False
            seen_dep_sets.add(dep_set)

        return True

    def all_done(self) -> bool:
        return len(self._completed) == len(self._steps)

    def remaining_count(self) -> int:
        return len(self._steps) - len(self._completed)

    # ------------------------------------------------------------------
    # Mutations
    # ------------------------------------------------------------------

    def mark_completed(self, step_number: int, result: StepResult) -> None:
        self._completed.add(step_number)
        self._results[step_number] = result

    def add_steps(self, steps: list[PlanStep]) -> None:
        """Add revised steps (from mid-execution replanning)."""
        for s in steps:
            self._steps[s.step_number] = s

    def remove_pending(self) -> None:
        """Remove all steps that haven't been completed yet."""
        pending = [sn for sn in self._steps if sn not in self._completed]
        for sn in pending:
            del self._steps[sn]

    # ------------------------------------------------------------------
    # Accessors
    # ------------------------------------------------------------------

    @property
    def steps(self) -> dict[int, PlanStep]:
        return self._steps

    @property
    def results(self) -> dict[int, StepResult]:
        return self._results

    @property
    def completed(self) -> set[int]:
        return self._completed
