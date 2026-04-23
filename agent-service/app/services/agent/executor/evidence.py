from __future__ import annotations

import json
import logging
from typing import Any

from app.schemas.types import (
    EvidenceEntry,
    SkillConfig,
    StructuredScratchPad,
    UnresolvedGap,
)

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Schema helpers
# ---------------------------------------------------------------------------


def _resolve_schema_type(field_path: str, schema: dict) -> str | None:
    """Walk a JSON Schema to find the declared type for a dot-delimited field path.

    Returns the JSON Schema type string (e.g. 'string', 'integer', 'number',
    'boolean', 'array', 'object') or None if the field isn't declared.
    """
    parts = field_path.replace('[', '.').replace(']', '').split('.')
    current = schema
    for part in parts:
        if not isinstance(current, dict):
            return None
        props = current.get('properties', {})
        if part in props:
            current = props[part]
        else:
            # Try items (array element)
            items = current.get('items', {})
            if isinstance(items, dict) and items.get('properties', {}).get(part):
                current = items['properties'][part]
            else:
                return None
    return current.get('type') if isinstance(current, dict) else None


def _coerce_to_schema_type(value: Any, schema_type: str | None) -> Any:
    """Coerce *value* to match the declared JSON Schema type.

    Best-effort — returns the original value unchanged if coercion fails or
    the schema type is unknown/None.
    """
    if schema_type is None or value is None:
        return value

    _coercions: dict[str, type | None] = {
        'string': str,
        'integer': int,
        'number': float,
    }

    try:
        if schema_type in _coercions:
            target = _coercions[schema_type]
            return value if isinstance(value, target) else target(value)  # type: ignore[arg-type, misc]
        if schema_type == 'boolean' and not isinstance(value, bool):
            if isinstance(value, str):
                return value.lower() in ('true', '1', 'yes')
            return bool(value)
    except (ValueError, TypeError):
        pass
    return value


# ---------------------------------------------------------------------------
# Evidence processing
# ---------------------------------------------------------------------------


def _process_evidence_action(
    action_input: dict,
    step_number: int,
    skill: SkillConfig,
    step_ledger_entries: list[EvidenceEntry],
    step_ledger_gaps: list[UnresolvedGap],
) -> tuple[str, bool]:
    """Process a single evidence action dict and mutate the ledger lists.

    Returns ``(result_text, is_error)``.
    """
    action = action_input.get('action', '')
    if action == 'add_entry':
        raw_value = action_input.get('value')
        field_path = action_input.get('field_path', '')
        if skill.output_schema:
            expected_type = _resolve_schema_type(field_path, skill.output_schema)
            raw_value = _coerce_to_schema_type(raw_value, expected_type)
        entry = EvidenceEntry(
            field_path=field_path,
            value=raw_value,
            source=action_input.get('source', 'unknown'),
            step_number=step_number,
            confidence=action_input.get('confidence', 'high'),
        )
        step_ledger_entries.append(entry)
        return f'Evidence recorded: {entry.field_path} = {entry.value!r}', False
    if action == 'add_gap':
        gap = UnresolvedGap(
            field_path=action_input.get('field_path', ''),
            description=action_input.get('description', ''),
            queries_tried=action_input.get('queries_tried', []),
            step_number=step_number,
        )
        step_ledger_gaps.append(gap)
        return f'Gap recorded: {gap.field_path} — {gap.description}', False
    if action == 'add_document_ref':
        ref = action_input.get('document_ref', '')
        step_ledger_entries.append(
            EvidenceEntry(
                field_path='_document_refs',
                value=ref,
                source='agent',
                step_number=step_number,
            )
        )
        return f'Document reference recorded: {ref}', False
    return f'Unknown evidence action: {action}', True


# ---------------------------------------------------------------------------
# Chunk registry helpers (citation enrichment)
# ---------------------------------------------------------------------------


def _index_retrieval_chunks(raw_output: Any, registry: dict[str, dict]) -> None:
    """Extract chunk metadata from retrieval tool results into the registry."""
    try:
        # Unwrap MCP content blocks: [{"type": "text", "text": "..."}]
        if isinstance(raw_output, list):
            for block in raw_output:
                if isinstance(block, dict) and block.get('type') == 'text':
                    raw_output = block.get('text', '')
                    break
            else:
                return

        data = json.loads(raw_output) if isinstance(raw_output, str) else raw_output
        if not isinstance(data, dict):
            return
        for chunk in data.get('chunks', []):
            cid = chunk.get('chunk_id')
            if cid:
                registry[cid] = chunk
    except Exception:
        pass  # best-effort — don't break execution


def _enrich_citations(
    citations: list[str], registry: dict[str, dict]
) -> list[dict[str, Any]]:
    """Map citation source IDs to CitationPayload dicts using the chunk registry."""
    enriched: list[dict[str, Any]] = []
    for source_id in citations:
        chunk = registry.get(source_id)
        if chunk:
            payload: dict[str, Any] = {
                'chunkId': chunk.get('chunk_id', source_id),
            }
            if chunk.get('document_id'):
                payload['documentId'] = chunk['document_id']
            if chunk.get('original_filename'):
                payload['documentName'] = chunk['original_filename']
            if chunk.get('page_number') is not None:
                payload['pageNumber'] = chunk['page_number']
            content = chunk.get('content', '')
            if content:
                payload['snippet'] = content[:500]
            if chunk.get('score') is not None:
                payload['score'] = chunk['score']
            # Pack remaining metadata into the flexible JSON field
            meta: dict[str, Any] = {}
            for key in (
                'section_header',
                'doc_type',
                'tax_year',
                'entity_name',
                'jurisdiction',
                'document_category',
                'filer_code',
                'binder_code',
                'document_number',
                'is_table',
            ):
                val = chunk.get(key)
                if val is not None and val not in {'', 0}:
                    meta[key] = val
            if meta:
                payload['metadata'] = meta
            enriched.append(payload)
        else:
            # URL or untracked chunk — pass through as minimal citation
            enriched.append({'chunkId': source_id})
    return enriched


# ---------------------------------------------------------------------------
# Output capture fallback chain
# ---------------------------------------------------------------------------


def _capture_output_fallback(final_output: Any) -> Any:
    """Return *final_output* if it is a non-empty dict, else ``None``."""
    if isinstance(final_output, dict) and final_output:
        return final_output
    return None


def _build_output_from_scratch_pad(
    scratch_pad: StructuredScratchPad,
) -> dict | None:
    """Attempt to build a valid output dict from scratch pad extracted values.

    Returns a dict with ``output_text`` and ``output_docs`` if the scratch pad
    contains enough data, otherwise ``None``.
    """
    ev_section = scratch_pad.read_section('extracted_values')
    hypothesis = scratch_pad.read_section('current_hypothesis')

    # Need at least some extracted data to build a meaningful output
    if not ev_section and not hypothesis:
        return None

    parts = []
    if hypothesis:
        parts.append(hypothesis.strip())
    if ev_section:
        parts.append(ev_section.strip())

    if not parts:
        return None

    return {
        'output_text': '\n\n'.join(parts),
        'output_docs': [],
    }


def _extract_recent_tool_results(
    messages: list[dict],
    *,
    limit: int = 3,
) -> str:
    """Extract text from the most recent tool_result blocks in messages.

    Returns a concatenated string of the last *limit* tool results.
    """
    results: list[str] = []
    for msg in reversed(messages):
        if len(results) >= limit:
            break
        content = msg.get('content')
        if not isinstance(content, list):
            continue
        for blk in content:
            if len(results) >= limit:
                break
            if isinstance(blk, dict) and blk.get('type') == 'tool_result':
                tc = blk.get('content', '')
                if isinstance(tc, str) and tc.strip():
                    results.append(tc[:1000])
                elif isinstance(tc, list):
                    text_parts = [
                        p.get('text', '')
                        for p in tc
                        if isinstance(p, dict) and p.get('type') == 'text'
                    ]
                    joined = ' '.join(text_parts).strip()
                    if joined:
                        results.append(joined[:1000])
    results.reverse()
    return '\n---\n'.join(results)
