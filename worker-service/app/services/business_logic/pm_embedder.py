"""
PM entity embedder — serialize, embed, and upsert/delete PM objects in Weaviate.

Each PM entity (project, task, comment) is stored as a single Weaviate object
with its own embedding vector.  No chunking is needed because PM text is short.

Uses ``voyage-3`` (general-purpose model) instead of ``voyage-finance-2``.
"""

import functools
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
from app.services.weaviate_client import tenant_collection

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


# ---------------------------------------------------------------------------
# Upsert / Delete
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
        coll.data.replace(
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
