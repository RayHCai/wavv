"""
Weaviate property name constants for the ProjectManagement collection.

Follows the same pattern as weaviate_schema.py but with PM-specific properties.
Each PM entity (project, task, comment) is stored as a single object — no
hierarchical chunking needed.

Adding a new property checklist:
  1. Add a PM_PROP_* constant here
  2. Add it to _pm_object_to_properties() in pm_embedder.py
  3. Add it to unpack_pm_properties() below
  4. Add it to _pm_desired_properties() in scripts/setup_weaviate.py
  5. If it needs filtering, add it to _build_pm_filters() in pm_retrieval.py
"""

from typing import Any

from app.core.config import settings

# ---------------------------------------------------------------------------
# Collection name
# ---------------------------------------------------------------------------
COLLECTION_PM = settings.WEAVIATE_PM_COLLECTION_NAME

# ---------------------------------------------------------------------------
# Core identity
# ---------------------------------------------------------------------------
PM_PROP_ENTITY_ID = 'entity_id'  # CUID of the source record
PM_PROP_ENTITY_TYPE = 'entity_type'  # 'project' | 'task' | 'comment'

# ---------------------------------------------------------------------------
# Content fields
# ---------------------------------------------------------------------------
PM_PROP_CONTENT = 'content'  # Serialized searchable text
PM_PROP_CONTENT_BM25 = 'content_bm25'  # Same content, separate BM25 index

# ---------------------------------------------------------------------------
# Project-level fields (present on all entity types)
# ---------------------------------------------------------------------------
PM_PROP_PROJECT_ID = 'project_id'
PM_PROP_PROJECT_NAME = 'project_name'
PM_PROP_ORGANIZATION_ID = 'organization_id'

# ---------------------------------------------------------------------------
# Task-level fields (null/empty for projects)
# ---------------------------------------------------------------------------
PM_PROP_TASK_ID = 'task_id'
PM_PROP_TASK_NAME = 'task_name'
PM_PROP_TASK_NUMBER = 'task_number'
PM_PROP_SECTION_NAME = 'section_name'
PM_PROP_APPROVAL_STATUS = 'approval_status'
PM_PROP_DUE_DATE = 'due_date'

# ---------------------------------------------------------------------------
# Authorship / assignment
# ---------------------------------------------------------------------------
PM_PROP_CREATED_BY = 'created_by'  # User ID who created the entity
PM_PROP_CREATED_BY_NAME = 'created_by_name'
PM_PROP_ASSIGNEES = 'assignees'  # TEXT_ARRAY of user IDs (from custom fields)

# ---------------------------------------------------------------------------
# Comment-specific
# ---------------------------------------------------------------------------
PM_PROP_IS_RESOLVED = 'is_resolved'

# ---------------------------------------------------------------------------
# Timestamps
# ---------------------------------------------------------------------------
PM_PROP_CREATED_AT = 'created_at'
PM_PROP_UPDATED_AT = 'updated_at'


# ---------------------------------------------------------------------------
# Aggregate set of all PM_PROP_* constants
# ---------------------------------------------------------------------------
ALL_PM_PROPERTIES: frozenset[str] = frozenset(
    v
    for k, v in dict(globals()).items()
    if k.startswith('PM_PROP_') and isinstance(v, str)
)

# ---------------------------------------------------------------------------
# Type-safe defaults for every PM property
# ---------------------------------------------------------------------------
_PM_PROPERTY_DEFAULTS: dict[str, Any] = {
    PM_PROP_ENTITY_ID: '',
    PM_PROP_ENTITY_TYPE: '',
    PM_PROP_CONTENT: '',
    PM_PROP_CONTENT_BM25: '',
    PM_PROP_PROJECT_ID: '',
    PM_PROP_PROJECT_NAME: '',
    PM_PROP_ORGANIZATION_ID: '',
    PM_PROP_TASK_ID: '',
    PM_PROP_TASK_NAME: '',
    PM_PROP_TASK_NUMBER: 0,
    PM_PROP_SECTION_NAME: '',
    PM_PROP_APPROVAL_STATUS: '',
    PM_PROP_DUE_DATE: '',
    PM_PROP_CREATED_BY: '',
    PM_PROP_CREATED_BY_NAME: '',
    PM_PROP_ASSIGNEES: (),
    PM_PROP_IS_RESOLVED: False,
    PM_PROP_CREATED_AT: '',
    PM_PROP_UPDATED_AT: '',
}


def unpack_pm_properties(obj: Any) -> dict[str, Any]:
    """Read a Weaviate PM response object into a dict keyed by PM_PROP_* constants.

    Canonical READ-side counterpart to _pm_object_to_properties() in pm_embedder.py.
    """
    raw = getattr(obj, 'properties', None) or {}
    out: dict[str, Any] = {}
    for prop, default in _PM_PROPERTY_DEFAULTS.items():
        value = raw.get(prop)
        if value is None:
            out[prop] = list(default) if isinstance(default, tuple) else default
        else:
            out[prop] = value
    return out
