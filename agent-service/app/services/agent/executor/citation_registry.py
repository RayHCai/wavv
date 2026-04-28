"""Harness-driven citation registry.

Assigns ``[N]`` citation markers *before* the LLM sees chunk content,
replacing the post-hoc regex normalisation pipeline.  The LLM uses
pre-assigned markers; finalization compacts numbering and builds the
``citations`` array + ``_citations_payload`` structurally — no regex
pattern matching needed for citation format detection.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any, Literal

logger = logging.getLogger(__name__)

_MARKER_RE = re.compile(r'\[(\d+)\]')


@dataclass
class CitationEntry:
    """A single citation in the registry."""

    number: int  # The [N] marker number (1-indexed)
    source_id: str  # chunk_id, URL, or manual ID
    source_type: Literal['chunk', 'url', 'manual']
    # Metadata from chunk registry or web tool
    document_id: str = ''
    document_name: str = ''
    page_number: int | None = None
    section_header: str = ''
    snippet: str = ''
    score: float | None = None
    jurisdiction: str = ''
    entity_name: str = ''
    extra_metadata: dict[str, Any] = field(default_factory=dict)


class CitationRegistry:
    """Assigns and tracks ``[N]`` citation markers for an execution session.

    Created once per ``execute()`` call via ``EvidenceState``.  Chunk IDs
    and URLs are registered as they arrive from tool results; the LLM sees
    the ``[N]`` directly in chunk headers or tool output.

    At finalization the registry compacts numbering (dropping unused
    markers) and produces the ``citations`` list + ``_citations_payload``
    without any regex-based format detection.
    """

    def __init__(self) -> None:
        self._entries: dict[int, CitationEntry] = {}  # N -> CitationEntry
        self._source_index: dict[str, int] = {}  # source_id -> N (dedup)
        self._next_number: int = 1

    def __len__(self) -> int:
        return len(self._entries)

    # ------------------------------------------------------------------
    # Registration
    # ------------------------------------------------------------------

    def register(
        self,
        source_id: str,
        source_type: Literal['chunk', 'url', 'manual'] = 'chunk',
        **metadata: Any,
    ) -> int:
        """Register a source and return its ``[N]`` number.

        If *source_id* was already registered, returns the existing number
        (dedup).
        """
        existing = self._source_index.get(source_id)
        if existing is not None:
            return existing

        n = self._next_number
        self._next_number += 1

        entry = CitationEntry(
            number=n,
            source_id=source_id,
            source_type=source_type,
            document_id=metadata.get('document_id', '') or '',
            document_name=metadata.get('original_filename', '') or '',
            page_number=metadata.get('page_number'),
            section_header=metadata.get('section_header', '') or '',
            snippet=(metadata.get('content', '') or '')[:500],
            score=metadata.get('score'),
            jurisdiction=metadata.get('jurisdiction', '') or '',
            entity_name=metadata.get('entity_name', '') or '',
            extra_metadata={
                k: v
                for k, v in metadata.items()
                if k
                not in {
                    'document_id',
                    'original_filename',
                    'page_number',
                    'section_header',
                    'content',
                    'score',
                    'jurisdiction',
                    'entity_name',
                    'chunk_id',
                }
                and v is not None
                and v not in ('', 0)
            },
        )

        self._entries[n] = entry
        self._source_index[source_id] = n
        return n

    # ------------------------------------------------------------------
    # Lookup
    # ------------------------------------------------------------------

    def get(self, n: int) -> CitationEntry | None:
        """Look up a citation by its ``[N]`` number."""
        return self._entries.get(n)

    def get_by_source(self, source_id: str) -> int | None:
        """Look up the ``[N]`` number for a *source_id*."""
        return self._source_index.get(source_id)

    def entries_for_document(self, document_id: str) -> list[CitationEntry]:
        """Return all entries whose ``document_id`` or ``source_id`` matches."""
        return [
            e
            for e in self._entries.values()
            if document_id in (e.document_id, e.source_id)
        ]

    @property
    def count(self) -> int:
        return len(self._entries)

    # ------------------------------------------------------------------
    # Summary (for evaluator context)
    # ------------------------------------------------------------------

    def to_summary(self, max_entries: int = 30) -> str:
        """Return a compact text summary of all registered citations.

        Used by the evaluator to verify that output claims trace back to
        actual retrieved sources.
        """
        if not self._entries:
            return '(no citations registered)'

        lines: list[str] = []
        for n in sorted(self._entries)[:max_entries]:
            e = self._entries[n]
            parts = [f'[{n}]']
            if e.document_name:
                parts.append(e.document_name)
            elif e.document_id:
                parts.append(f'doc:{e.document_id[:16]}')
            if e.section_header:
                parts.append(f'section="{e.section_header}"')
            if e.page_number is not None:
                parts.append(f'p.{e.page_number}')
            if e.snippet:
                parts.append(f'"{e.snippet[:80]}..."')
            elif e.source_type == 'url':
                parts.append(e.source_id[:60])
            lines.append(' | '.join(parts))

        result = '\n'.join(lines)
        if len(self._entries) > max_entries:
            result += f'\n... and {len(self._entries) - max_entries} more'
        return result

    # ------------------------------------------------------------------
    # Integrity check (runs before finalize, on original numbering)
    # ------------------------------------------------------------------

    def check_integrity(self, output_text: str) -> tuple[bool, str]:
        """Verify all ``[N]`` markers in *output_text* exist in the registry.

        Returns ``(passed, detail_message)``.  Pure set-membership — no
        regex pattern matching for citation *format* detection.
        """
        referenced = {int(m) for m in _MARKER_RE.findall(output_text)}

        if not referenced and not self._entries:
            return True, 'No citations used — skipped'

        issues: list[str] = []
        for n in sorted(referenced):
            if n not in self._entries:
                issues.append(f'[{n}] not in citation registry')

        orphaned = [n for n in self._entries if n not in referenced]
        orphan_detail = (
            f' ({len(orphaned)} unreferenced citation(s))' if orphaned else ''
        )

        if issues:
            return False, '; '.join(issues) + orphan_detail

        return True, (
            f'{len(referenced)} citation(s) verified'
            f', {len(self._entries)} total registered' + orphan_detail
        )

    # ------------------------------------------------------------------
    # Finalization (compacts numbering, builds output arrays)
    # ------------------------------------------------------------------

    def finalize(
        self,
        output_text: str,
    ) -> tuple[str, list[str], list[dict[str, Any]]]:
        """Compact citation numbering and build output arrays.

        1. Scan *output_text* for referenced ``[N]`` markers.
        2. Build a gap-free remap (old N → new N, sorted, 1-indexed).
        3. Rewrite *output_text* with compacted markers.
        4. Build ``citations`` list (only referenced entries, no gaps).
        5. Build ``_citations_payload`` (enriched dicts), grouped by page.

        Returns ``(rewritten_output_text, citations, citations_payload)``.
        """
        referenced = sorted({int(m) for m in _MARKER_RE.findall(output_text)})

        if not referenced:
            return output_text, [], []

        # Build remap: old_N → new_N (1-indexed, gap-free)
        remap: dict[int, int] = {}
        for new_n, old_n in enumerate(referenced, start=1):
            remap[old_n] = new_n

        # Rewrite output_text
        def _remap_marker(m: re.Match) -> str:
            old = int(m.group(1))
            new = remap.get(old)
            return f'[{new}]' if new is not None else m.group(0)

        rewritten = _MARKER_RE.sub(_remap_marker, output_text)

        # Build citations list + payloads (only referenced entries)
        citations: list[str] = []
        payloads: list[dict[str, Any]] = []

        for old_n in referenced:
            entry = self._entries.get(old_n)
            if entry is None:
                # LLM used a [N] not in registry — empty placeholder
                citations.append('')
                continue
            citations.append(entry.source_id)
            payloads.append(self._build_payload(entry))

        # Group by page (reuse existing logic)
        from .evidence import _group_citations_by_page

        payloads = _group_citations_by_page(payloads)

        return rewritten, citations, payloads

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _build_payload(self, entry: CitationEntry) -> dict[str, Any]:
        """Build a CitationPayload dict from a ``CitationEntry``."""
        payload: dict[str, Any] = {'chunkId': entry.source_id}
        if entry.document_id:
            payload['documentId'] = entry.document_id
        if entry.document_name:
            payload['documentName'] = entry.document_name
        if entry.page_number is not None:
            payload['pageNumber'] = entry.page_number
        if entry.snippet:
            payload['snippet'] = entry.snippet
        if entry.score is not None:
            payload['score'] = entry.score
        # URL-type citations: propagate the URL as sourceUrl so the
        # frontend can open it in a new tab.
        if entry.source_type == 'url':
            payload['sourceUrl'] = entry.source_id

        meta: dict[str, Any] = {}
        for attr in ('section_header', 'jurisdiction', 'entity_name'):
            val = getattr(entry, attr, None)
            if val:
                meta[attr] = val
        meta.update(entry.extra_metadata)
        if meta:
            payload['metadata'] = meta

        return payload
