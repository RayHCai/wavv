"""
PM entity embedder — serialize, embed, and upsert/delete PM objects in Weaviate.

Each PM entity (project, task, comment) is stored as a single Weaviate object
with its own embedding vector.  No chunking is needed because PM text is short.

Uses ``voyage-3`` (general-purpose model) instead of ``voyage-finance-2``.

Batch path (preferred): ``batch_upsert_pm_entities`` groups multiple entities
into a single Voyage AI call and a single Weaviate ``batch.add_object()`` round-trip.
"""

import dataclasses
import functools
import random
import time
import uuid
from typing import Any

import structlog
import voyageai
from tenacity import (
    retry,
    retry_if_exception_type,
    stop_after_attempt,
    stop_after_delay,
    wait_exponential,
)

from app.core.config import settings
from app.services.business_logic import pm_schema as _ps
from app.services.weaviate_client import (
    create_weaviate_client,
    ensure_tenant_exists,
    tenant_collection,
    wait_for_shard_ready,
)

logger = structlog.get_logger()


# ---------------------------------------------------------------------------
# Deterministic UUID from entity_id (stable across upserts)
# ---------------------------------------------------------------------------


def _entity_uuid(entity_id: str) -> str:
    """Derive a deterministic UUID-5 from a PM entity ID."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f'pm:{entity_id}'))


# ---------------------------------------------------------------------------
# Content serialization — flatten PM entity → searchable text
# ---------------------------------------------------------------------------


def _serialize_project(data: dict[str, Any]) -> str:
    """Serialize a project to searchable text."""
    parts: list[str] = []
    parts.append(f'Project: {data.get("name", "")}')
    if data.get('description'):
        parts.append(f'Description: {data["description"]}')
    if data.get('sections'):
        section_names = [s.get('name', '') for s in data['sections'] if s.get('name')]
        if section_names:
            parts.append(f'Sections: {", ".join(section_names)}')
    if data.get('members'):
        member_names = []
        for m in data['members']:
            name = m.get('name') or m.get('fullName') or ''
            if name:
                member_names.append(name)
        if member_names:
            parts.append(f'Members: {", ".join(member_names)}')
    return '\n'.join(parts)


def _serialize_task(data: dict[str, Any]) -> str:
    """Serialize a task to searchable text."""
    parts: list[str] = []
    parts.append(f'Task: {data.get("name", "")}')
    if data.get('description'):
        parts.append(f'Description: {data["description"]}')
    if data.get('sectionName'):
        parts.append(f'Section: {data["sectionName"]}')
    if data.get('approvalStatus'):
        parts.append(f'Status: {data["approvalStatus"]}')
    if data.get('dueAt'):
        parts.append(f'Due: {data["dueAt"]}')
    if data.get('customFieldValues'):
        for cfv in data['customFieldValues']:
            cf_name = cfv.get('customFieldName') or cfv.get('name', '')
            cf_val = cfv.get('displayValue') or cfv.get('value', '')
            if cf_name and cf_val:
                parts.append(f'{cf_name}: {cf_val}')
    if data.get('projectName'):
        parts.append(f'Project: {data["projectName"]}')
    return '\n'.join(parts)


def _serialize_comment(data: dict[str, Any]) -> str:
    """Serialize a comment to searchable text."""
    parts: list[str] = []
    comment_text = data.get('comment', '')
    parts.append(f'Comment: {comment_text}')
    if data.get('taskName'):
        parts.append(f'On task: {data["taskName"]}')
    if data.get('projectName'):
        parts.append(f'In project: {data["projectName"]}')
    if data.get('createdByName'):
        parts.append(f'By: {data["createdByName"]}')
    return '\n'.join(parts)


_SERIALIZERS = {
    'project': _serialize_project,
    'task': _serialize_task,
    'comment': _serialize_comment,
}


def _serialize_pm_entity(entity_type: str, data: dict[str, Any]) -> str:
    """Serialize a PM entity to searchable text."""
    serializer = _SERIALIZERS.get(entity_type)
    if not serializer:
        msg = f'Unknown PM entity type: {entity_type}'
        raise ValueError(msg)
    return serializer(data)


# ---------------------------------------------------------------------------
# Property extraction — PM entity → Weaviate property dict
# ---------------------------------------------------------------------------


def _extract_assignees(data: dict[str, Any]) -> list[str]:
    """Extract assignee user IDs from custom field values."""
    assignees: list[str] = []
    for cfv in data.get('customFieldValues', []):
        if cfv.get('dataType') == 'USER' and cfv.get('value'):
            assignees.append(str(cfv['value']))
    return assignees


def _pm_object_to_properties(
    entity_id: str,
    entity_type: str,
    data: dict[str, Any],
    content: str,
) -> dict[str, Any]:
    """Convert a PM entity to a Weaviate property dict."""
    props: dict[str, Any] = {
        _ps.PM_PROP_ENTITY_ID: entity_id,
        _ps.PM_PROP_ENTITY_TYPE: entity_type,
        _ps.PM_PROP_CONTENT: content,
        _ps.PM_PROP_CONTENT_BM25: content,
        _ps.PM_PROP_ORGANIZATION_ID: data.get('organizationId', ''),
        _ps.PM_PROP_PROJECT_ID: data.get('projectId', '') or data.get('id', ''),
        _ps.PM_PROP_PROJECT_NAME: data.get('projectName', '')
        or (data.get('name', '') if entity_type == 'project' else ''),
        _ps.PM_PROP_TASK_ID: data.get('taskId', '')
        or (data.get('id', '') if entity_type == 'task' else ''),
        _ps.PM_PROP_TASK_NAME: data.get('taskName', '')
        or (data.get('name', '') if entity_type == 'task' else ''),
        _ps.PM_PROP_TASK_NUMBER: data.get('taskNumber', 0) or 0,
        _ps.PM_PROP_SECTION_NAME: data.get('sectionName', ''),
        _ps.PM_PROP_APPROVAL_STATUS: data.get('approvalStatus', ''),
        _ps.PM_PROP_DUE_DATE: str(data.get('dueAt', '') or ''),
        _ps.PM_PROP_CREATED_BY: data.get('createdById', ''),
        _ps.PM_PROP_CREATED_BY_NAME: data.get('createdByName', ''),
        _ps.PM_PROP_ASSIGNEES: _extract_assignees(data),
        _ps.PM_PROP_IS_RESOLVED: bool(data.get('isResolved', False)),
        _ps.PM_PROP_CREATED_AT: str(data.get('createdAt', '') or ''),
        _ps.PM_PROP_UPDATED_AT: str(data.get('updatedAt', '') or ''),
    }
    return props


# ---------------------------------------------------------------------------
# Embedding
# ---------------------------------------------------------------------------


@functools.lru_cache(maxsize=1)
def _get_voyage_client() -> voyageai.Client:
    """Return a cached VoyageAI client (created once per process)."""
    return voyageai.Client(
        api_key=settings.VOYAGE_AI_API_KEY,
        max_retries=0,
    )


@retry(
    wait=wait_exponential(multiplier=2, min=1, max=30),
    stop=(stop_after_attempt(4) | stop_after_delay(120)),
    retry=retry_if_exception_type(Exception),
    before_sleep=lambda rs: logger.warning(
        'voyage_pm_embed_retrying',
        attempt=rs.attempt_number,
        wait=rs.next_action.sleep,
    ),
    reraise=True,
)
def _embed_text(text: str) -> list[float]:
    """Embed text using voyage-3 (general-purpose model)."""
    result = _get_voyage_client().embed(
        texts=[text],
        model=settings.PM_EMBEDDING_MODEL,
        input_type='document',
    )
    return result.embeddings[0]


# Max texts per single Voyage API call (PM entities are short, 128 is safe).
_VOYAGE_BATCH_SIZE = 128


@retry(
    wait=wait_exponential(multiplier=2, min=1, max=30),
    stop=(stop_after_attempt(4) | stop_after_delay(120)),
    retry=retry_if_exception_type(Exception),
    before_sleep=lambda rs: logger.warning(
        'voyage_pm_batch_embed_retrying',
        attempt=rs.attempt_number,
        wait=rs.next_action.sleep,
    ),
    reraise=True,
)
def _embed_texts_batch(texts: list[str]) -> list[list[float]]:
    """Embed multiple texts in one Voyage API call."""
    result = _get_voyage_client().embed(
        texts=texts,
        model=settings.PM_EMBEDDING_MODEL,
        input_type='document',
    )
    return result.embeddings


# ---------------------------------------------------------------------------
# Batch dataclass
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True, slots=True)
class _PreparedPmEntity:
    """A PM entity ready for Weaviate batch insertion."""

    entity_id: str
    entity_type: str
    properties: dict[str, Any]
    vector: list[float]
    weaviate_uuid: str


# ---------------------------------------------------------------------------
# Batch Weaviate insert (mirrors _batch_insert_chunks in document_embedder)
# ---------------------------------------------------------------------------


def _batch_insert_pm_entities(
    tenant_coll: Any,
    entities: list[_PreparedPmEntity],
    organization_id: str,
    max_retries: int = 3,
) -> None:
    """Batch-insert PM entities with retries.

    Deterministic UUIDs make retries idempotent.  ``batch.add_object``
    has built-in upsert semantics (insert-or-replace).
    """
    for attempt in range(max_retries):
        with tenant_coll.batch.dynamic() as batch:
            for entity in entities:
                obj_uuid = batch.add_object(
                    properties=entity.properties,
                    vector={'default': entity.vector},
                    uuid=entity.weaviate_uuid,
                )
                if obj_uuid is None:
                    msg = f'batch.add_object returned None for PM entity {entity.entity_id}'
                    raise RuntimeError(msg)

        failed_objects = tenant_coll.batch.failed_objects
        failed_count = len(failed_objects) if failed_objects else 0

        if failed_count == 0:
            return

        error_messages = (
            {obj.message for obj in failed_objects[:5]} if failed_objects else set()
        )
        is_bucket_race = any(
            'bucket already registered' in msg for msg in error_messages
        )

        if attempt < max_retries - 1:
            if is_bucket_race:
                delay = 10.0 + 5.0 * attempt + random.uniform(0, 2.0)
            else:
                delay = min(2.0 * 2**attempt, 15.0) + random.uniform(0, 1.0)
            logger.warning(
                'weaviate_pm_batch_insert_retrying',
                attempt=attempt + 1,
                max_retries=max_retries,
                failed_count=failed_count,
                total_entities=len(entities),
                delay=delay,
                organization_id=organization_id,
                error_samples=list(error_messages),
                is_bucket_race=is_bucket_race,
            )
            time.sleep(delay)
            continue

        msg = (
            f'PM batch insert failed after {max_retries} attempts: '
            f'{failed_count}/{len(entities)} failed. '
            f'Errors: {error_messages}'
        )
        raise RuntimeError(msg)


# ---------------------------------------------------------------------------
# Batch upsert orchestrator
# ---------------------------------------------------------------------------


async def batch_upsert_pm_entities(
    entities: list[dict[str, Any]],
    organization_id: str,
) -> dict[str, Any]:
    """Serialize, batch-embed, and batch-insert multiple PM entities.

    Args:
        entities: List of dicts with keys ``entity_id``, ``entity_type``, ``data``.
        organization_id: Weaviate tenant ID.

    Returns:
        Dict with success status and counts.
    """
    # 1. Serialize all entities to text + properties
    prepared: list[tuple[dict[str, Any], str, str, dict[str, Any]]] = []
    for ent in entities:
        try:
            content = _serialize_pm_entity(ent['entity_type'], ent['data'])
        except (ValueError, KeyError):
            logger.warning('pm_batch_serialize_skip', entity_id=ent.get('entity_id'))
            continue
        if not content.strip():
            logger.warning('pm_batch_empty_content_skip', entity_id=ent['entity_id'])
            continue
        properties = _pm_object_to_properties(
            ent['entity_id'],
            ent['entity_type'],
            ent['data'],
            content,
        )
        weaviate_uuid = _entity_uuid(ent['entity_id'])
        prepared.append((properties, content, weaviate_uuid, ent))

    if not prepared:
        return {'success': True, 'inserted_count': 0}

    # 2. Batch embed via Voyage AI (chunk into sub-batches if very large)
    all_texts = [content for _, content, _, _ in prepared]
    all_vectors: list[list[float]] = []
    for i in range(0, len(all_texts), _VOYAGE_BATCH_SIZE):
        sub_batch = all_texts[i : i + _VOYAGE_BATCH_SIZE]
        vectors = _embed_texts_batch(sub_batch)
        all_vectors.extend(vectors)

    # 3. Assemble prepared entity objects
    pm_entities: list[_PreparedPmEntity] = []
    for idx, (properties, _content, weaviate_uuid, ent) in enumerate(prepared):
        pm_entities.append(
            _PreparedPmEntity(
                entity_id=ent['entity_id'],
                entity_type=ent['entity_type'],
                properties=properties,
                vector=all_vectors[idx],
                weaviate_uuid=weaviate_uuid,
            )
        )

    # 4. Batch insert into Weaviate (with outer retry for bucket-race)
    last_error: Exception | None = None
    for outer_attempt in range(3):
        client = create_weaviate_client()
        try:
            collection = client.collections.get(_ps.COLLECTION_PM)
            ensure_tenant_exists(collection, organization_id)
            wait_for_shard_ready(collection, organization_id, max_attempts=5)

            tenant_coll = collection.with_tenant(organization_id)
            _batch_insert_pm_entities(tenant_coll, pm_entities, organization_id)

            logger.info(
                'pm_entities_batch_upserted',
                count=len(pm_entities),
                organization_id=organization_id,
            )
            return {'success': True, 'inserted_count': len(pm_entities)}

        except RuntimeError as e:
            last_error = e
            if 'bucket already registered' in str(e) and outer_attempt < 2:
                delay = 10.0 * (outer_attempt + 1) + random.uniform(0, 3.0)
                logger.warning(
                    'pm_batch_bucket_race_reconnecting',
                    attempt=outer_attempt + 1,
                    delay=delay,
                    organization_id=organization_id,
                )
                client.close()
                time.sleep(delay)
                continue
            raise
        except Exception:
            raise
        finally:
            client.close()

    raise last_error  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Single-entity upsert (kept as fallback) / Delete
# ---------------------------------------------------------------------------


async def upsert_pm_entity(
    entity_id: str,
    entity_type: str,
    organization_id: str,
    data: dict[str, Any],
) -> None:
    """Serialize, embed, and upsert a PM entity into Weaviate.

    Idempotent — uses a deterministic UUID so repeated calls for the same
    entity_id overwrite the previous object.
    """
    content = _serialize_pm_entity(entity_type, data)
    if not content.strip():
        logger.warning(
            'pm_empty_content_skip', entity_id=entity_id, entity_type=entity_type
        )
        return

    properties = _pm_object_to_properties(entity_id, entity_type, data, content)
    embedding = _embed_text(content)
    weaviate_uuid = _entity_uuid(entity_id)

    with tenant_collection(organization_id, _ps.COLLECTION_PM) as coll:
        if coll.data.exists(weaviate_uuid):
            coll.data.replace(
                properties=properties,
                vector=embedding,
                uuid=weaviate_uuid,
            )
        else:
            coll.data.insert(
                properties=properties,
                vector=embedding,
                uuid=weaviate_uuid,
            )

    logger.info(
        'pm_entity_upserted',
        entity_id=entity_id,
        entity_type=entity_type,
        organization_id=organization_id,
        content_length=len(content),
    )


async def delete_pm_entity(
    entity_id: str,
    entity_type: str,
    organization_id: str,
) -> None:
    """Delete a PM entity from Weaviate by its deterministic UUID."""
    weaviate_uuid = _entity_uuid(entity_id)

    try:
        with tenant_collection(organization_id, _ps.COLLECTION_PM) as coll:
            coll.data.delete_by_id(weaviate_uuid)
        logger.info(
            'pm_entity_deleted',
            entity_id=entity_id,
            entity_type=entity_type,
            organization_id=organization_id,
        )
    except Exception as e:
        # Object may not exist — log and move on
        logger.warning(
            'pm_entity_delete_failed',
            entity_id=entity_id,
            entity_type=entity_type,
            error=str(e),
        )
