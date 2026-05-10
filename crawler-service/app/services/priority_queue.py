"""Min-heap priority queue for crawl URL scheduling."""

from __future__ import annotations

import heapq
from typing import TYPE_CHECKING, Any, Generic, Protocol, TypeVar

if TYPE_CHECKING:
    from collections.abc import Iterator


class _SupportsLessThan(Protocol):
    def __lt__(self, other: Any, /) -> bool: ...


T = TypeVar('T', bound=_SupportsLessThan)


class CrawlPriorityQueue(Generic[T]):  # noqa: UP046
    """A min-heap backed priority queue.

    Provides ``__len__`` and ``__bool__`` so that existing
    ``while self.queue`` and ``len(self.queue)`` patterns work unchanged.

    Items must implement ``__lt__`` for heap ordering.
    """

    __slots__ = ('_heap',)

    def __init__(self) -> None:
        self._heap: list[T] = []

    # ── Core operations ───────────────────────────────────────────────────────

    def push(self, item: T) -> None:
        """Add *item* to the queue."""
        heapq.heappush(self._heap, item)

    def pop(self) -> T:
        """Remove and return the lowest-priority (highest-urgency) item."""
        return heapq.heappop(self._heap)

    def peek(self) -> T:
        """Return the lowest-priority item without removing it."""
        return self._heap[0]

    # ── Container protocol ────────────────────────────────────────────────────

    def __len__(self) -> int:
        return len(self._heap)

    def __bool__(self) -> bool:
        return bool(self._heap)

    def __iter__(self) -> Iterator[T]:
        """Yield items in priority order (**destructive** — drains the heap)."""
        while self._heap:
            yield heapq.heappop(self._heap)
