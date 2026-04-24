"""
PM retrieval — hybrid search + reranking over the ProjectManagement collection.

Follows the same pattern as rag_retrieval.py but with PM-specific:
  - Query analysis prompt (project/task/assignee filters vs tax/jurisdiction)
  - Filter construction
  - Simpler relaxation (fewer filter dimensions)

Reuses the same VoyageAI reranking and Weaviate hybrid search mechanics.
"""

import contextlib
import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

import structlog
import voyageai
import weaviate.classes.query

from app.core.config import settings
from app.services.business_logic import pm_schema as _ps
from app.services.business_logic.haiku_helpers import parse_json_response
from app.services.langfuse_client import langfuse_generation
from app.services.redis_pool import get_async_redis
from app.services.weaviate_client import create_weaviate_client, ensure_tenant_ready

logger = structlog.get_logger()

# Redis cache TTL for query embeddings
_REDIS_CACHE_TTL = 3600

# Default retrieval sizes
_DEFAULT_SEARCH_TOP_K = 30
_DEFAULT_RERANK_TOP_K = 10

# Non-TEXT PM properties excluded from BM25 query
_NON_TEXT_PM_PROPERTIES = frozenset(
    {
        _ps.PM_PROP_TASK_NUMBER,  # INT
        _ps.PM_PROP_IS_RESOLVED,  # BOOL
        _ps.PM_PROP_ASSIGNEES,  # TEXT_ARRAY
    }
)

# BM25-searchable PM properties
_BM25_PM_QUERY_PROPERTIES: list[str] = sorted(
    v
    for k, v in vars(_ps).items()
    if k.startswith('PM_PROP_')
    and isinstance(v, str)
    and v not in _NON_TEXT_PM_PROPERTIES
)

# ---------------------------------------------------------------------------
# Query analysis prompt — PM-specific
# ---------------------------------------------------------------------------

_PM_QUERY_ANALYSIS_PROMPT = """Extract search filters from a user query about project management items (projects, tasks, comments). Return ONLY a JSON object with these fields:

- "project_name": Project name if mentioned. null if not mentioned.
- "task_name": Task name if mentioned. null if not mentioned.
- "assignee_name": Name of assigned person if mentioned. null if not mentioned.
- "section_name": Section/column name if mentioned (e.g. "Federal", "State", "Review"). null if not mentioned.
- "entity_type": If the query targets a specific type, one of "project", "task", or "comment". null if any type is acceptable.
- "approval_status": If mentioned (e.g. "approved", "pending", "rejected"). null if not mentioned.
- "date_range": If the user mentions a time constraint (e.g. "due this week", "created last month"), describe it briefly. null if not mentioned.
- "query_type": One of "specific_lookup" (looking for a particular item by name/number) or "conceptual" (general search across PM items).

CRITICAL: Leave any field null if not clearly mentioned. Do not guess or infer.

Respond with ONLY the JSON object. No markdown, no explanation."""

_PM_QUERY_ANALYSIS_MODEL = 'claude-haiku-4-5-20251001'


# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------


@dataclass
class PmSearchParameters:
    """Parameters for PM hybrid search."""

    alpha: float = 0.6  # Default slightly favours semantic
    filters: dict[str, Any] = field(default_factory=dict)
    query_type: str = 'conceptual'


@dataclass
class PmCandidate:
    """A PM entity retrieved from Weaviate."""

    entity_id: str
    entity_type: str
    content: str
    score: float
    project_id: str = ''
    project_name: str = ''
    task_id: str = ''
    task_name: str = ''
    task_number: int = 0
    section_name: str = ''
    approval_status: str = ''
    due_date: str = ''
    created_by: str = ''
    created_by_name: str = ''
    assignees: list[str] = field(default_factory=list)
    is_resolved: bool = False
    created_at: str = ''
    updated_at: str = ''


# ---------------------------------------------------------------------------
# Query analysis
# ---------------------------------------------------------------------------


async def _analyse_pm_query(query: str) -> PmSearchParameters:
    """Use Claude Haiku to extract PM-specific search parameters from the query."""
    import anthropic

    try:
        client = anthropic.AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)

        async with langfuse_generation(
            name='pm_query_analysis',
            model=_PM_QUERY_ANALYSIS_MODEL,
            input_payload={'query': query},
        ) as gen:
            response = await client.messages.create(
                model=_PM_QUERY_ANALYSIS_MODEL,
                max_tokens=256,
                messages=[{'role': 'user', 'content': query}],
                system=_PM_QUERY_ANALYSIS_PROMPT,
            )
            raw = response.content[0].text
            gen.set_output(output={'raw_response': raw})

        parsed = parse_json_response(raw)
    except Exception as e:
        logger.warning('pm_query_analysis_failed', error=str(e))
        return PmSearchParameters()

    if not isinstance(parsed, dict):
        logger.warning('pm_query_analysis_unexpected_type', type=type(parsed).__name__)
        return PmSearchParameters()

    filters: dict[str, Any] = {}
    if parsed.get('project_name'):
        filters[_ps.PM_PROP_PROJECT_NAME] = parsed['project_name']
    if parsed.get('entity_type'):
        filters[_ps.PM_PROP_ENTITY_TYPE] = parsed['entity_type']
    if parsed.get('section_name'):
        filters[_ps.PM_PROP_SECTION_NAME] = parsed['section_name']
    if parsed.get('approval_status'):
        filters[_ps.PM_PROP_APPROVAL_STATUS] = parsed['approval_status']

    query_type = parsed.get('query_type', 'conceptual')
    alpha = 0.4 if query_type == 'specific_lookup' else 0.6

    return PmSearchParameters(alpha=alpha, filters=filters, query_type=query_type)


# ---------------------------------------------------------------------------
# Embedding
# ---------------------------------------------------------------------------


async def _get_pm_query_embedding(query: str) -> list[float]:
    """Generate query embedding with voyage-3 and Redis cache."""
    if not settings.VOYAGE_AI_API_KEY:
        msg = 'VOYAGE_AI_API_KEY not configured'
        raise ValueError(msg)

    query_hash = hashlib.sha256(f'pm:{query}'.encode()).hexdigest()
    cache_key = f'pm_query_embedding:{query_hash}'

    try:
        redis_client = get_async_redis()
        cached = await redis_client.get(cache_key)
        if cached:
            return json.loads(cached)
    except Exception:
        redis_client = None

    client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
    result = client.embed(
        texts=[query],
        model=settings.PM_EMBEDDING_MODEL,
        input_type='query',
    )
    embedding = result.embeddings[0]

    if redis_client:
        with contextlib.suppress(Exception):
            await redis_client.set(
                cache_key, json.dumps(embedding), ex=_REDIS_CACHE_TTL
            )

    return embedding


# ---------------------------------------------------------------------------
# Filter construction
# ---------------------------------------------------------------------------


def _build_pm_filters(
    filters: dict[str, Any],
) -> weaviate.classes.query.Filter | None:
    """Build a Weaviate Filter from PM search parameters."""
    from weaviate.classes.query import Filter

    parts: list[Filter] = []

    if _ps.PM_PROP_ENTITY_TYPE in filters:
        parts.append(
            Filter.by_property(_ps.PM_PROP_ENTITY_TYPE).equal(
                filters[_ps.PM_PROP_ENTITY_TYPE]
            )
        )
    if _ps.PM_PROP_PROJECT_NAME in filters:
        parts.append(
            Filter.by_property(_ps.PM_PROP_PROJECT_NAME).like(
                f'*{filters[_ps.PM_PROP_PROJECT_NAME]}*'
            )
        )
    if _ps.PM_PROP_SECTION_NAME in filters:
        parts.append(
            Filter.by_property(_ps.PM_PROP_SECTION_NAME).like(
                f'*{filters[_ps.PM_PROP_SECTION_NAME]}*'
            )
        )
    if _ps.PM_PROP_APPROVAL_STATUS in filters:
        parts.append(
            Filter.by_property(_ps.PM_PROP_APPROVAL_STATUS).equal(
                filters[_ps.PM_PROP_APPROVAL_STATUS]
            )
        )

    if not parts:
        return None
    if len(parts) == 1:
        return parts[0]
    # AND all filter parts
    combined = parts[0]
    for p in parts[1:]:
        combined = combined & p
    return combined


# ---------------------------------------------------------------------------
# Hybrid search
# ---------------------------------------------------------------------------


def _convert_to_pm_candidate(obj: Any) -> PmCandidate:
    """Convert a Weaviate response object to a PmCandidate."""
    props = _ps.unpack_pm_properties(obj)
    score = 0.0
    if hasattr(obj, 'metadata') and obj.metadata and hasattr(obj.metadata, 'score'):
        score = obj.metadata.score or 0.0
    return PmCandidate(
        entity_id=props[_ps.PM_PROP_ENTITY_ID],
        entity_type=props[_ps.PM_PROP_ENTITY_TYPE],
        content=props[_ps.PM_PROP_CONTENT],
        score=score,
        project_id=props[_ps.PM_PROP_PROJECT_ID],
        project_name=props[_ps.PM_PROP_PROJECT_NAME],
        task_id=props[_ps.PM_PROP_TASK_ID],
        task_name=props[_ps.PM_PROP_TASK_NAME],
        task_number=props[_ps.PM_PROP_TASK_NUMBER],
        section_name=props[_ps.PM_PROP_SECTION_NAME],
        approval_status=props[_ps.PM_PROP_APPROVAL_STATUS],
        due_date=props[_ps.PM_PROP_DUE_DATE],
        created_by=props[_ps.PM_PROP_CREATED_BY],
        created_by_name=props[_ps.PM_PROP_CREATED_BY_NAME],
        assignees=props[_ps.PM_PROP_ASSIGNEES],
        is_resolved=props[_ps.PM_PROP_IS_RESOLVED],
        created_at=props[_ps.PM_PROP_CREATED_AT],
        updated_at=props[_ps.PM_PROP_UPDATED_AT],
    )


async def _pm_hybrid_search(
    query_embedding: list[float],
    search_params: PmSearchParameters,
    organization_id: str,
    query_text: str,
    top_k: int = _DEFAULT_SEARCH_TOP_K,
) -> list[PmCandidate]:
    """Perform hybrid search over the PM collection."""
    combined_filter = _build_pm_filters(search_params.filters)

    client = create_weaviate_client()
    try:
        collection = client.collections.get(_ps.COLLECTION_PM)
        ensure_tenant_ready(collection, organization_id)
        tenant_coll = collection.with_tenant(organization_id)

        # Return all PM properties
        return_props = list(_ps.ALL_PM_PROPERTIES)

        hybrid_kwargs: dict[str, Any] = {
            'query': query_text,
            'vector': query_embedding,
            'target_vector': 'default',
            'alpha': search_params.alpha,
            'limit': top_k,
            'return_metadata': weaviate.classes.query.MetadataQuery(score=True),
            'return_properties': return_props,
            'query_properties': _BM25_PM_QUERY_PROPERTIES,
        }
        if combined_filter is not None:
            hybrid_kwargs['filters'] = combined_filter

        try:
            response = tenant_coll.query.hybrid(**hybrid_kwargs)
        except Exception as exc:
            if 'roaringset' in str(exc).lower():
                # Fallback to pure vector search
                hybrid_kwargs['alpha'] = 1.0
                hybrid_kwargs.pop('filters', None)
                response = tenant_coll.query.hybrid(**hybrid_kwargs)
            else:
                raise

        candidates = [_convert_to_pm_candidate(obj) for obj in response.objects]
        candidates.sort(key=lambda c: c.score, reverse=True)

        logger.info(
            'pm_hybrid_search_complete',
            num_candidates=len(candidates),
            alpha=search_params.alpha,
            filters=search_params.filters,
        )
        return candidates

    finally:
        client.close()


# ---------------------------------------------------------------------------
# Reranking
# ---------------------------------------------------------------------------


async def _rerank_pm_candidates(
    query: str,
    candidates: list[PmCandidate],
    top_k: int = _DEFAULT_RERANK_TOP_K,
) -> list[PmCandidate]:
    """Rerank PM candidates using VoyageAI rerank-2."""
    if not candidates:
        return []
    if len(candidates) <= 1:
        return candidates[:top_k]

    documents = [c.content for c in candidates]

    client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
    rerank_result = client.rerank(
        query=query,
        documents=documents,
        model='rerank-2',
        top_k=min(top_k, len(candidates)),
    )

    reranked: list[PmCandidate] = []
    for result in rerank_result.results:
        candidate = candidates[result.index]
        candidate.score = result.relevance_score
        reranked.append(candidate)

    logger.info(
        'pm_rerank_complete',
        input_count=len(candidates),
        output_count=len(reranked),
    )
    return reranked


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------


async def retrieve_pm_chunks(
    query: str,
    organization_id: str,
    top_k: int | None = None,
) -> dict[str, Any]:
    """Pure PM retrieval: analyse → embed → hybrid search → rerank → return.

    Returns a dict matching the PmRetrieveResponse schema.
    """
    import asyncio

    # Step 1: Query analysis + embedding in parallel
    search_params_task = _analyse_pm_query(query)
    embedding_task = _get_pm_query_embedding(query)
    search_params, query_embedding = await asyncio.gather(
        search_params_task, embedding_task
    )

    requested_top_k = top_k or _DEFAULT_RERANK_TOP_K

    # Step 2: Hybrid search
    candidates = await _pm_hybrid_search(
        query_embedding=query_embedding,
        search_params=search_params,
        organization_id=organization_id,
        query_text=query,
        top_k=max(requested_top_k * 3, _DEFAULT_SEARCH_TOP_K),
    )

    # Step 3: Filter relaxation — if no results and we had filters, retry without
    relaxation_level = 0
    if not candidates and search_params.filters:
        relaxation_level = 1
        candidates = await _pm_hybrid_search(
            query_embedding=query_embedding,
            search_params=PmSearchParameters(alpha=search_params.alpha),
            organization_id=organization_id,
            query_text=query,
            top_k=max(requested_top_k * 3, _DEFAULT_SEARCH_TOP_K),
        )

    # Step 4: Rerank
    reranked = await _rerank_pm_candidates(
        query=query,
        candidates=candidates,
        top_k=requested_top_k,
    )

    # Step 5: Serialize to response dict
    items = []
    for c in reranked:
        items.append(
            {
                'entity_id': c.entity_id,
                'entity_type': c.entity_type,
                'content': c.content,
                'score': round(c.score, 4),
                'project_id': c.project_id,
                'project_name': c.project_name,
                'task_id': c.task_id,
                'task_name': c.task_name,
                'task_number': c.task_number,
                'section_name': c.section_name,
                'approval_status': c.approval_status,
                'due_date': c.due_date,
                'created_by': c.created_by,
                'created_by_name': c.created_by_name,
                'assignees': c.assignees,
                'is_resolved': c.is_resolved,
                'created_at': c.created_at,
                'updated_at': c.updated_at,
            }
        )

    return {
        'query': query,
        'items': items,
        'metadata': {
            'num_candidates': len(candidates),
            'num_reranked': len(reranked),
            'query_type': search_params.query_type,
            'alpha': search_params.alpha,
            'filters': search_params.filters,
            'relaxation_level_used': relaxation_level,
        },
    }
