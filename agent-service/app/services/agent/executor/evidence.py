from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from app.schemas.types import (
    EvidenceEntry,
    SkillConfig,
    StructuredScratchPad,
    UnresolvedGap,
)

if TYPE_CHECKING:
    from app.services.agent.executor.citation_registry import CitationRegistry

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
    citation_registry: CitationRegistry | None = None,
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
    if action == 'cite_source':
        url = action_input.get('url', '')
        title = action_input.get('title', '')
        if not url or citation_registry is None:
            msg = (
                'cite_source requires a url'
                if not url
                else 'Citation registry not available'
            )
            return msg, True
        n = citation_registry.register(
            source_id=url,
            source_type='url',
            original_filename=title,
        )
        return (
            f'Source registered as [{n}]. Use [{n}] in output_text to cite it.',
            False,
        )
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
    except (json.JSONDecodeError, KeyError, TypeError):
        pass  # best-effort — don't break execution


def _inject_chunk_headers(raw_output: Any) -> Any:
    """Prepend a structured metadata header to each chunk's content.

    This gives the synthesiser explicit metadata (document name, page,
    section, jurisdiction, entity) so it can ground extractions and build
    citations without guessing from chunk text alone.

    Returns the mutated output (same object or a new string).
    """
    try:
        data = raw_output
        if isinstance(data, list):
            for block in data:
                if isinstance(block, dict) and block.get('type') == 'text':
                    data = json.loads(block['text'])
                    break
            else:
                return raw_output
        elif isinstance(data, str):
            data = json.loads(data)

        if not isinstance(data, dict):
            return raw_output

        for chunk in data.get('chunks', []):
            cid = (chunk.get('chunk_id') or '?')[:12]
            doc = chunk.get('original_filename', '')
            page = chunk.get('page_number', '')
            section = chunk.get('section_header', '')
            jurisdiction = chunk.get('jurisdiction', '')
            entity = chunk.get('entity_name', '')
            parts = [f'chunk_id={cid}']
            if doc:
                parts.append(f'doc={doc}')
            if page not in (None, '', 0):
                parts.append(f'page={page}')
            if section:
                parts.append(f'section={section}')
            if jurisdiction:
                parts.append(f'jurisdiction={jurisdiction}')
            if entity:
                parts.append(f'entity={entity}')
            header = f'[{" | ".join(parts)}]'
            original_content = chunk.get('content', '')
            chunk['content'] = f'{header}\n{original_content}'

        # Re-serialize back to string if the original was a string
        if isinstance(raw_output, str):
            return json.dumps(data)
        if isinstance(raw_output, list):
            # Re-wrap as MCP content block
            return [{'type': 'text', 'text': json.dumps(data)}]
    except (json.JSONDecodeError, KeyError, TypeError):
        return raw_output  # best-effort — don't break execution
    else:
        return data


# ---------------------------------------------------------------------------
# Harness-driven citation helpers (registry-based)
# ---------------------------------------------------------------------------


def _parse_raw_output(raw_output: Any) -> dict | None:
    """Parse MCP content blocks or JSON string into a dict.

    Returns ``None`` if *raw_output* cannot be parsed.
    """
    data = raw_output
    if isinstance(data, list):
        for block in data:
            if isinstance(block, dict) and block.get('type') == 'text':
                data = json.loads(block['text'])
                break
        else:
            return None
    elif isinstance(data, str):
        data = json.loads(data)
    return data if isinstance(data, dict) else None


def _register_and_inject_chunk_headers(
    raw_output: Any,
    chunk_registry: dict[str, dict],
    citation_registry: CitationRegistry,
) -> Any:
    """Index chunks, register in citation registry, and inject ``[N]`` headers.

    Combines the responsibilities of ``_index_retrieval_chunks`` and
    ``_inject_chunk_headers`` into a single pass.  Each chunk gets a ``[N]``
    number from the registry, and the header becomes::

        [N] doc=Return.pdf | page=2 | section=Intro

    The LLM sees ``[N]`` directly and uses it in ``output_text``.
    """
    try:
        data = _parse_raw_output(raw_output)
        if data is None:
            return raw_output

        for chunk in data.get('chunks', []):
            cid = chunk.get('chunk_id')
            if not cid:
                continue

            # Preserve existing chunk_registry behaviour
            chunk_registry[cid] = chunk

            # Register in citation registry and get [N]
            n = citation_registry.register(
                source_id=cid,
                source_type='chunk',
                **chunk,
            )

            # Build header with [N] marker (no raw chunk_id)
            doc = chunk.get('original_filename', '')
            page = chunk.get('page_number', '')
            section = chunk.get('section_header', '')
            jurisdiction = chunk.get('jurisdiction', '')
            entity = chunk.get('entity_name', '')

            parts: list[str] = []
            if doc:
                parts.append(f'doc={doc}')
            if page not in (None, '', 0):
                parts.append(f'page={page}')
            if section:
                parts.append(f'section={section}')
            if jurisdiction:
                parts.append(f'jurisdiction={jurisdiction}')
            if entity:
                parts.append(f'entity={entity}')

            meta_str = f' {" | ".join(parts)}' if parts else ''
            header = f'[{n}]{meta_str}'
            chunk['content'] = f'{header}\n{chunk.get("content", "")}'

        # Re-serialize
        result: Any
        if isinstance(raw_output, str):
            result = json.dumps(data)
        elif isinstance(raw_output, list):
            result = [{'type': 'text', 'text': json.dumps(data)}]
        else:
            result = data
    except Exception:
        return raw_output  # best-effort
    else:
        return result


def _register_web_source(
    url: str,
    citation_registry: CitationRegistry,
    title: str = '',
    domain: str = '',
) -> int:
    """Register a web URL in the citation registry and return its ``[N]``."""
    return citation_registry.register(
        source_id=url,
        source_type='url',
        original_filename=title or domain or url,
    )


def _seed_context_document_citations(
    document_ids: list[str],
    citation_registry: CitationRegistry,
    doc_names: dict[str, str] | None = None,
) -> str:
    """Pre-register document IDs from input context into the citation registry.

    Called at execution start when ``input_context['document_ids']`` is present
    or when the download manifest carries forward document IDs from a prior
    attempt.

    *doc_names* is an optional mapping of document_id → filename for display.

    Returns a prompt annotation string telling the LLM which ``[N]`` markers
    correspond to which document IDs.
    """
    if not document_ids:
        return ''

    names = doc_names or {}
    annotations: list[str] = []
    for doc_id in document_ids:
        fname = names.get(doc_id, '')
        n = citation_registry.register(
            source_id=doc_id,
            source_type='manual',
            document_id=doc_id,
            original_filename=fname,
        )
        label = f'{fname} ({doc_id})' if fname else doc_id
        annotations.append(f'- {label} → cite as [{n}]')

    return (
        '## Document citation markers\n\n'
        'The following documents are attached to this task. Use the '
        'citation markers shown when referencing them in your output:\n'
        + '\n'.join(annotations)
    )


def _prior_citation_annotations(
    citation_registry: CitationRegistry,
    seeded_source_ids: set[str],
) -> str:
    """Build annotation text for citation entries carried over from a prior attempt.

    Entries whose ``source_id`` is in *seeded_source_ids* are already covered
    by the document-marker annotations and are skipped.  Only chunk / URL
    entries from a prior attempt are listed here so the LLM knows what
    ``[N]`` markers in the scratch pad refer to.
    """
    lines: list[str] = []
    for n in sorted(citation_registry._entries):
        entry = citation_registry._entries[n]
        if entry.source_id in seeded_source_ids:
            continue
        parts: list[str] = []
        if entry.document_name:
            parts.append(entry.document_name)
        elif entry.document_id:
            parts.append(f'doc:{entry.document_id[:24]}')
        if entry.section_header:
            parts.append(f'section="{entry.section_header}"')
        if entry.page_number is not None:
            parts.append(f'p.{entry.page_number}')
        label = ' | '.join(parts) if parts else entry.source_id[:40]
        lines.append(f'- [{n}] {label}')

    if not lines:
        return ''

    return (
        '\n\n## Prior-attempt citation markers\n\n'
        'The following citation markers were assigned during a previous '
        'execution attempt. They may appear in your scratch pad values. '
        'Continue using these markers when referencing these sources:\n'
        + '\n'.join(lines)
    )


def _register_linked_documents(
    raw_output: Any,
    citation_registry: CitationRegistry,
) -> Any:
    """Detect ``linkedFiles`` in MCP tool output and register as citations.

    When an MCP tool (e.g. ``get_pm_entity``) returns a response containing a
    ``linkedFiles`` array, each document is registered in the citation
    registry and a header is prepended to the result so the LLM sees the
    ``[N]`` markers alongside the document references.

    Returns the (possibly annotated) output.
    """
    try:
        data = _parse_raw_output(raw_output)
        linked_files = data.get('linkedFiles', []) if data is not None else []
        # MCP tools commonly wrap responses in {"data": {...}} — traverse
        # into the wrapper to find linkedFiles nested one level deeper.
        if not linked_files and isinstance(data, dict):
            inner = data.get('data')
            if isinstance(inner, dict):
                linked_files = inner.get('linkedFiles', [])
        if not linked_files:
            return raw_output

        annotations: list[str] = []
        for doc in linked_files:
            doc_id = doc.get('id', '')
            if not doc_id:
                continue
            doc_name = doc.get('originalName') or doc.get('filename') or doc_id
            n = citation_registry.register(
                source_id=doc_id,
                source_type='manual',
                document_id=doc_id,
                original_filename=doc_name,
            )
            annotations.append(f'[{n}] {doc_name}')

        if not annotations:
            return raw_output

        header = (
            '[Citation markers for linked documents — use these markers '
            'in your output when referencing these documents:\n'
            + '\n'.join(annotations)
            + ']\n\n'
        )

        # Prepend annotation to the serialized output
        if isinstance(raw_output, str):
            return header + raw_output
        if isinstance(raw_output, list):
            # MCP content blocks — inject into first text block or prepend
            injected = False
            for block in raw_output:
                if isinstance(block, dict) and block.get('type') == 'text':
                    block['text'] = header + block.get('text', '')
                    injected = True
                    break
            return (
                raw_output
                if injected
                else [{'type': 'text', 'text': header}, *raw_output]
            )
        # Dict: serialize with header
        return header + json.dumps(data, indent=2, default=str)
    except Exception:
        return raw_output  # best-effort — don't break execution


def _finalize_citations_from_registry(
    output: dict[str, Any],
    citation_registry: CitationRegistry,
) -> dict[str, Any]:
    """Build ``citations`` + ``_citations_payload`` from the registry.

    Replaces the old ``normalize_citations`` + ``_enrich_citations`` pipeline
    with a purely structural approach: compact numbering, drop unused
    citations, group by page — no regex format detection.

    After processing ``[N]`` markers from the output text, also checks
    ``output_docs`` for document IDs that have registry entries but were
    not explicitly cited via markers.  These are appended as implicit
    citations so that documents the agent *used* are always traceable.
    """
    output_text = output.get('output_text', '')
    if not isinstance(output_text, str):
        return output

    rewritten, citations, payload = citation_registry.finalize(output_text)

    # --- Include output_docs not already covered by [N] markers -----------
    output_docs = output.get('output_docs', [])
    if output_docs and isinstance(output_docs, list):
        # Collect document IDs already represented in the citations
        covered_doc_ids: set[str] = set()
        for cid in citations:
            if cid:
                covered_doc_ids.add(cid)
        for p in payload:
            did = p.get('documentId')
            if did:
                covered_doc_ids.add(did)

        for doc_id in output_docs:
            if not isinstance(doc_id, str) or not doc_id:
                continue
            if doc_id in covered_doc_ids:
                continue
            entries = citation_registry.entries_for_document(doc_id)
            if entries:
                # Use the first matching entry as representative
                entry = entries[0]
                payload.append(citation_registry._build_payload(entry))
                citations.append(entry.source_id)
                covered_doc_ids.add(doc_id)

    output = dict(output)  # shallow copy
    output['output_text'] = rewritten
    output['citations'] = citations
    if payload:
        output['_citations_payload'] = payload

    return output


def _group_citations_by_page(
    payloads: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge citation payloads that share the same document + page.

    For PDFs and documents with page numbers, multiple chunks from the same
    page are collapsed into a single citation.  The merged citation keeps the
    highest score, concatenates snippets (separated by ``' … '``), and unions
    metadata (preferring the first non-None value for scalar keys; collecting
    unique ``section_header`` values into a list).

    Citations without a ``documentId`` or ``pageNumber`` pass through as-is.
    """
    grouped: dict[tuple[str, int], dict[str, Any]] = {}
    ungrouped: list[dict[str, Any]] = []
    # Preserve first-seen order
    order: list[tuple[str, int]] = []

    for p in payloads:
        doc_id = p.get('documentId')
        page = p.get('pageNumber')
        if doc_id is None or page is None:
            ungrouped.append(p)
            continue
        key = (doc_id, page)
        if key not in grouped:
            # Clone so we don't mutate the original
            grouped[key] = {**p, '_chunk_ids': [p.get('chunkId', '')]}
            order.append(key)
        else:
            existing = grouped[key]
            existing['_chunk_ids'].append(p.get('chunkId', ''))
            # Keep the highest score
            if p.get('score') is not None and (
                existing.get('score') is None or p['score'] > existing['score']
            ):
                existing['score'] = p['score']
            # Concatenate snippets
            new_snip = p.get('snippet', '')
            if new_snip:
                old_snip = existing.get('snippet', '')
                if old_snip:
                    existing['snippet'] = (old_snip + ' … ' + new_snip)[:800]
                else:
                    existing['snippet'] = new_snip[:800]
            # Merge metadata
            new_meta = p.get('metadata', {})
            if new_meta:
                old_meta = existing.setdefault('metadata', {})
                for mk, mv in new_meta.items():
                    if mk == 'section_header':
                        # Collect unique section headers
                        prev = old_meta.get('section_header')
                        if prev is None:
                            old_meta['section_header'] = mv
                        else:
                            prev_list = prev if isinstance(prev, list) else [prev]
                            if mv not in prev_list:
                                prev_list.append(mv)
                            old_meta['section_header'] = prev_list
                    elif mk not in old_meta:
                        old_meta[mk] = mv

    # Flatten back to a list, maintaining original encounter order
    result: list[dict[str, Any]] = []
    for key in order:
        entry = grouped[key]
        # Use the first chunk id as the primary chunkId
        entry.pop('_chunk_ids', None)
        result.append(entry)
    result.extend(ungrouped)
    return result


def _enrich_citations(
    citations: list[str], registry: dict[str, dict]
) -> list[dict[str, Any]]:
    """Map citation source IDs to CitationPayload dicts using the chunk registry."""
    enriched: list[dict[str, Any]] = []
    for raw_id in citations:
        # LLM may return citation as a dict instead of a plain string ID
        if isinstance(raw_id, dict):
            source_id = (
                raw_id.get('source_id')
                or raw_id.get('chunk_id')
                or raw_id.get('id', '')
            )
        else:
            source_id = raw_id
        if not isinstance(source_id, str) or not source_id:
            continue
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
    return _group_citations_by_page(enriched)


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
        'citations': [],
        'uncertainty_items': [],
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
