"""
Shared retrieval primitives — cached embedding, hybrid search, reranking.

Both ``rag_retrieval.py`` (TaxDocuments) and ``pm_retrieval.py``
(ProjectManagement) import from here so the underlying Weaviate +
VoyageAI mechanics are defined once.
"""

import contextlib
import hashlib
import json
from collections.abc import Callable
from typing import Any

import structlog
import voyageai
import weaviate.classes.query
import weaviate.exceptions

from app.core.config import settings
from app.services.langfuse_client import langfuse_generation
from app.services.redis_pool import get_async_redis
from app.services.weaviate_client import (
    create_weaviate_client,
    ensure_tenant_ready_fast,
)

logger = structlog.get_logger()

# Redis cache TTL for query embeddings (1 hour)
REDIS_CACHE_TTL = 3600


# ---------------------------------------------------------------------------
# 1. Cached query embedding
# ---------------------------------------------------------------------------


async def cached_query_embedding(
    query: str,
    *,
    model: str,
    cache_prefix: str = 'query_embedding',
) -> list[float]:
    """Generate a query embedding with VoyageAI, cached in Redis.

    Parameters
    ----------
    query:
        The raw query text.
    model:
        VoyageAI model name (e.g. ``voyage-finance-2``, ``voyage-3-large``).
    cache_prefix:
        Redis key prefix — use a distinct value per collection so hashes
        don't collide (e.g. ``"query_embedding"`` vs ``"pm_query_embedding"``).
    """
    if not settings.VOYAGE_AI_API_KEY:
        msg = 'VOYAGE_AI_API_KEY not configured'
        raise ValueError(msg)

    query_hash = hashlib.sha256(f'{cache_prefix}:{query}'.encode()).hexdigest()
    cache_key = f'{cache_prefix}:{query_hash}'

    # --- Redis cache lookup ---
    redis_client = None
    try:
        redis_client = get_async_redis()
        cached = await redis_client.get(cache_key)
        if cached:
            logger.info('query_embedding_cache_hit', prefix=cache_prefix)
            return json.loads(cached)
    except Exception:
        redis_client = None

    # --- VoyageAI embedding ---
    async with langfuse_generation(
        name='query_embedding',
        model=model,
        input_payload={'query': query},
        model_parameters={'input_type': 'query'},
        metadata={'cache_prefix': cache_prefix},
    ) as gen:
        client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
        result = client.embed(
            texts=[query],
            model=model,
            input_type='query',
        )
        embedding = result.embeddings[0]

        usage_details = None
        total_tokens = getattr(result, 'total_tokens', None)
        if total_tokens is not None:
            usage_details = {'input': total_tokens}
        gen.set_output(
            output={'embedding_dimension': len(embedding)},
            usage_details=usage_details,
        )

    # --- Cache the result ---
    if redis_client:
        with contextlib.suppress(Exception):
            await redis_client.set(cache_key, json.dumps(embedding), ex=REDIS_CACHE_TTL)

    return embedding


# ---------------------------------------------------------------------------
# 2. Hybrid search
# ---------------------------------------------------------------------------


async def hybrid_search[T](
    *,
    query_text: str,
    query_embedding: list[float],
    alpha: float,
    weaviate_filter: weaviate.classes.query.Filter | None,
    collection_name: str,
    organization_id: str,
    top_k: int,
    bm25_query_properties: list[str],
    return_properties: list[str],
    converter: Callable[[Any], T],
    tenant_collection: Any | None = None,
) -> list[T]:
    """Execute a Weaviate hybrid (BM25 + vector) search.

    This is the collection-agnostic core.  Callers supply collection-specific
    details (filter, properties, converter) while the Weaviate query
    mechanics and the ``roaringset`` BM25 fallback live here.

    Parameters
    ----------
    query_text:
        Raw query string (used by BM25 side of hybrid).
    query_embedding:
        Pre-computed query embedding vector.
    alpha:
        Hybrid weight — 0 = pure BM25, 1 = pure vector.
    weaviate_filter:
        Optional Weaviate ``Filter`` object.  ``None`` for unfiltered.
    collection_name:
        Weaviate collection to query.
    organization_id:
        Multi-tenant key.
    top_k:
        Maximum number of results to return.
    bm25_query_properties:
        Which TEXT properties BM25 should search.
    return_properties:
        Which properties to include in the response objects.
    converter:
        Callable that turns a Weaviate response object into the caller's
        domain dataclass (``ChunkCandidate``, ``PmCandidate``, …).
    tenant_collection:
        Pre-connected tenant collection.  When ``None`` (default) a fresh
        client is created and closed within this call.
    """
    owns_client = tenant_collection is None
    client = None

    try:
        if owns_client:
            client = create_weaviate_client()
            collection = client.collections.get(collection_name)
            ensure_tenant_ready_fast(collection, organization_id, collection_name)
            tenant_collection = collection.with_tenant(organization_id)

        hybrid_kwargs: dict[str, Any] = {
            'query': query_text,
            'vector': query_embedding,
            'target_vector': 'default',
            'alpha': alpha,
            'limit': top_k,
            'return_metadata': weaviate.classes.query.MetadataQuery(score=True),
            'return_properties': return_properties,
            'query_properties': bm25_query_properties,
        }
        if weaviate_filter is not None:
            hybrid_kwargs['filters'] = weaviate_filter

        try:
            response = tenant_collection.query.hybrid(**hybrid_kwargs)
        except Exception as exc:
            exc_msg = str(exc).lower()

            # Tenant doesn't exist in collection — return empty results
            # instead of crashing (org may not have data ingested yet).
            if 'tenant not found' in exc_msg:
                logger.warning(
                    'hybrid_search_tenant_not_found',
                    collection=collection_name,
                    organization_id=organization_id,
                )
                return []

            # Schema property missing — return empty results so a
            # schema migration can be rolled out without downtime.
            if 'no such prop' in exc_msg:
                logger.warning(
                    'hybrid_search_schema_prop_missing',
                    collection=collection_name,
                    error=str(exc),
                )
                return []

            # Fallback: roaringset index incompatible with BM25 WAND —
            # degrade to pure-vector search.
            if 'roaringset' in exc_msg:
                logger.warning(
                    'hybrid_search_roaringset_fallback',
                    collection=collection_name,
                )
                hybrid_kwargs['alpha'] = 1.0
                hybrid_kwargs.pop('filters', None)
                response = tenant_collection.query.hybrid(**hybrid_kwargs)
            else:
                raise

        candidates = [converter(obj) for obj in response.objects]
        candidates.sort(key=lambda c: c.score, reverse=True)  # type: ignore[attr-defined]

        logger.info(
            'hybrid_search_complete',
            collection=collection_name,
            num_candidates=len(candidates),
            alpha=alpha,
        )
        return candidates

    finally:
        if owns_client and client is not None:
            client.close()


# ---------------------------------------------------------------------------
# 3. Reranking
# ---------------------------------------------------------------------------


async def rerank_candidates[T](
    query: str,
    candidates: list[T],
    *,
    top_k: int,
    content_accessor: Callable[[T], str] = lambda c: c.content,  # type: ignore[attr-defined]
    model: str = 'rerank-2',
) -> list[T]:
    """Rerank a list of candidates using VoyageAI cross-encoder.

    Parameters
    ----------
    query:
        The original user query.
    candidates:
        Pre-retrieved candidates (any type with a ``.score`` attribute).
    top_k:
        How many to keep after reranking.
    content_accessor:
        Callable to extract the text content from a candidate for scoring.
        Defaults to ``lambda c: c.content``.
    model:
        VoyageAI rerank model name.
    """
    if not candidates:
        return []
    if len(candidates) <= 1:
        return candidates[:top_k]

    documents = [content_accessor(c) for c in candidates]

    async with langfuse_generation(
        name='semantic_reranking',
        model=model,
        input_payload={
            'query': query,
            'num_documents': len(documents),
            'top_k': top_k,
        },
        model_parameters={'top_k': top_k},
    ) as gen:
        client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
        rerank_result = client.rerank(
            query=query,
            documents=documents,
            model=model,
            top_k=min(top_k, len(candidates)),
        )

        usage_details = None
        total_tokens = getattr(rerank_result, 'total_tokens', None)
        if total_tokens is not None:
            usage_details = {'input': total_tokens}
        gen.set_output(
            output={
                'num_results': len(rerank_result.results),
                'top_scores': [
                    round(r.relevance_score, 4) for r in rerank_result.results[:5]
                ],
            },
            usage_details=usage_details,
        )

    reranked: list[T] = []
    for result in rerank_result.results:
        candidate = candidates[result.index]
        candidate.score = result.relevance_score  # type: ignore[attr-defined]
        reranked.append(candidate)

    logger.info(
        'rerank_complete',
        input_count=len(candidates),
        output_count=len(reranked),
    )
    return reranked
