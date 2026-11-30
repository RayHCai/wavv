"""Information Needs Registry — pre-submission enforcement gate.

A thread-safe structured registry that tracks what information the agent
declared it needs to find.  Exposed as a tool during execution.  The
``submit_output`` gate rejects output when any need has status
``not_attempted`` — the agent must at least try every declared need.

Needs are declared by:
1. The planner (``PlanOutput.initial_information_needs``)
2. The agent dynamically during execution (``information_needs.add``)
"""

from __future__ import annotations

import logging
import threading
import uuid
from dataclasses import dataclass, field
from typing import Literal

logger = logging.getLogger(__name__)

NeedStatus = Literal['not_attempted', 'searching', 'resolved', 'searched_not_found']


@dataclass
class InformationNeed:
    """A single tracked information need."""

    id: str
    description: str
    status: NeedStatus = 'not_attempted'
    sources_checked: list[str] = field(default_factory=list)
    resolution: str | None = None
    declared_by: Literal['planner', 'agent'] = 'agent'
    round_declared: int = 0
    round_resolved: int | None = None


class InformationNeedsRegistry:
    """Thread-safe registry of information needs.

    Follows the same locking pattern as :class:`StructuredScratchPad`.
    """

    def __init__(self) -> None:
        self._needs: dict[str, InformationNeed] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------------
    # Mutations
    # ------------------------------------------------------------------

    def add(
        self,
        description: str,
        *,
        declared_by: Literal['planner', 'agent'] = 'agent',
        round_num: int = 0,
        need_id: str | None = None,
    ) -> str:
        """Add a new information need.  Returns its ID."""
        nid = need_id or f'need_{uuid.uuid4().hex[:8]}'
        with self._lock:
            self._needs[nid] = InformationNeed(
                id=nid,
                description=description,
                declared_by=declared_by,
                round_declared=round_num,
            )
        logger.info(
            'Information need added: %s — %s (by %s)', nid, description, declared_by
        )
        return nid

    def resolve(
        self,
        need_id: str,
        resolution: str,
        round_num: int,
    ) -> bool:
        """Mark a need as resolved.  Returns False if *need_id* not found."""
        with self._lock:
            need = self._needs.get(need_id)
            if need is None:
                return False
            need.status = 'resolved'
            need.resolution = resolution
            need.round_resolved = round_num
        logger.info('Information need resolved: %s', need_id)
        return True

    def mark_not_found(
        self,
        need_id: str,
        sources_checked: list[str],
        round_num: int,
    ) -> bool:
        """Mark a need as searched but not found.  Returns False if not found."""
        with self._lock:
            need = self._needs.get(need_id)
            if need is None:
                return False
            need.status = 'searched_not_found'
            need.sources_checked = sources_checked
            need.round_resolved = round_num
        logger.info('Information need marked not found: %s', need_id)
        return True

    def mark_searching(self, need_id: str) -> bool:
        """Mark a need as actively being searched."""
        with self._lock:
            need = self._needs.get(need_id)
            if need is None:
                return False
            need.status = 'searching'
        return True

    # ------------------------------------------------------------------
    # Queries
    # ------------------------------------------------------------------

    def list_all(self) -> list[InformationNeed]:
        """Return all needs (snapshot)."""
        with self._lock:
            return list(self._needs.values())

    def get_not_attempted(self) -> list[InformationNeed]:
        """Return needs that have never been searched for."""
        with self._lock:
            return [n for n in self._needs.values() if n.status == 'not_attempted']

    def get_unresolved(self) -> list[InformationNeed]:
        """Return needs that are not yet resolved (includes searching)."""
        with self._lock:
            return [n for n in self._needs.values() if n.status != 'resolved']

    def has_not_attempted(self) -> bool:
        """Quick check for the submit_output gate."""
        with self._lock:
            return any(n.status == 'not_attempted' for n in self._needs.values())

    def completeness_ratio(self) -> float:
        """Fraction of needs that are resolved or searched_not_found."""
        with self._lock:
            total = len(self._needs)
            if total == 0:
                return 1.0
            done = sum(
                1
                for n in self._needs.values()
                if n.status in ('resolved', 'searched_not_found')
            )
            return done / total

    # ------------------------------------------------------------------
    # Serialization
    # ------------------------------------------------------------------

    def to_summary(self) -> str:
        """Compact text summary for prompt injection and pre-submission context."""
        with self._lock:
            if not self._needs:
                return '(no information needs declared)'

            lines: list[str] = []
            for n in self._needs.values():
                status_icon = {
                    'not_attempted': '[ ]',
                    'searching': '[~]',
                    'resolved': '[x]',
                    'searched_not_found': '[-]',
                }.get(n.status, '[?]')
                line = f'{status_icon} {n.id}: {n.description}'
                if n.resolution:
                    line += f' → {n.resolution[:80]}'
                if n.sources_checked:
                    line += f' (checked: {", ".join(n.sources_checked[:3])})'
                lines.append(line)
            return '\n'.join(lines)

    def to_eval_summary(self) -> str:
        """Structured summary for evaluator context."""
        with self._lock:
            total = len(self._needs)
            if total == 0:
                return 'No information needs declared.'

            resolved = sum(1 for n in self._needs.values() if n.status == 'resolved')
            not_found = sum(
                1 for n in self._needs.values() if n.status == 'searched_not_found'
            )
            not_attempted = sum(
                1 for n in self._needs.values() if n.status == 'not_attempted'
            )
            searching = sum(1 for n in self._needs.values() if n.status == 'searching')

            parts = [
                f'Total: {total}',
                f'Resolved: {resolved}',
                f'Not found: {not_found}',
            ]
            if not_attempted:
                parts.append(f'NOT ATTEMPTED: {not_attempted}')
            if searching:
                parts.append(f'Still searching: {searching}')

            summary = ' | '.join(parts)

            if not_attempted:
                na_needs = [
                    n for n in self._needs.values() if n.status == 'not_attempted'
                ]
                summary += '\nUnattempted needs:\n' + '\n'.join(
                    f'  - {n.description}' for n in na_needs[:5]
                )

            return summary
