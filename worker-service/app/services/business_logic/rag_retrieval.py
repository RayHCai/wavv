import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field
from functools import reduce
from operator import or_
from typing import Any

import redis.asyncio as aioredis
import structlog
import voyageai
import weaviate

from app.core.config import settings
from app.services.business_logic import weaviate_schema as _ws
from app.services.business_logic.document_embedder import chunk_id_to_weaviate_uuid
from app.services.business_logic.entity_normalization import normalize_entity_name
from app.services.business_logic.haiku_helpers import parse_json_response
from app.services.business_logic.patterns import CHUNK_LEVEL_TEXT
from app.services.core_api_client import CoreAPIClient
from app.services.langfuse_client import (
    langfuse_generation,
)
from app.services.weaviate_client import create_weaviate_client, ensure_tenant_ready

logger = structlog.get_logger()

# Constants
REDIS_CACHE_TTL = 3600  # 1 hour cache for embeddings
TEMPERATURE = 0.2  # Low temperature for factual queries
MIN_WORKPAPER_COUNT = 2
MIN_RETURN_RATIO = 0.7
_IDENTIFIER_HIGH_COUNT = 3
_IDENTIFIER_MEDIUM_COUNT = 2

# Entity-related filter keys used in relaxation and broadening
_ENTITY_FILTER_KEYS = frozenset(
    {_ws.PROP_ENTITY_ID, _ws.PROP_ENTITY_NAME, _ws.PROP_FILER_CODE}
)
_ENTITY_TEXT_FILTER_KEYS = frozenset({_ws.PROP_ENTITY_NAME, _ws.PROP_FILER_CODE})

# Non-TEXT properties excluded from BM25 search.  TEXT_ARRAY uses roaringset
# index (crashes BM25 WAND), INT/BOOL/NUMBER have no text index.
_NON_TEXT_PROPERTIES = frozenset(
    {
        _ws.PROP_JURISDICTIONS,  # TEXT_ARRAY
        _ws.PROP_CHUNK_LEVEL,  # INT
        _ws.PROP_PAGE_NUMBER,  # INT
        _ws.PROP_TAX_YEAR,  # INT
        _ws.PROP_IS_TABLE,  # BOOL
        _ws.PROP_IS_AMENDED,  # BOOL
        _ws.PROP_OCR_QUALITY_SCORE,  # NUMBER
    }
)

# Auto-derive BM25-searchable properties: all PROP_* TEXT constants from
# weaviate_schema, excluding non-TEXT types above.  New TEXT properties are
# picked up automatically.
_BM25_QUERY_PROPERTIES: list[str] = sorted(
    v
    for k, v in vars(_ws).items()
    if k.startswith('PROP_') and v not in _NON_TEXT_PROPERTIES
)

_AMBIGUOUS_MIN_ALPHA = 0.6

QUERY_ANALYSIS_SYSTEM_PROMPT = """Extract search filters from a user query about tax/financial documents. Return ONLY a JSON object with these fields:

- "jurisdiction": Full US state name if mentioned (e.g. "Connecticut", "New York"). null if not mentioned.
- "tax_year": Integer year if mentioned (e.g. 2021). null if not mentioned. A year is NOT a form number.
- "form_type": Tax form identifier if specifically referenced (e.g. "1040", "CT-1120CU", "W-2", "Schedule K-1"). null if not mentioned or unclear. Do NOT confuse years (2021) with form numbers (1040).
- "entity_name": Company, person, or entity name if mentioned (e.g. "Perrigo", "Smith LLC", "ABC Corp"). null if not mentioned.
- "filer_code": Entity or filer abbreviation code if mentioned (e.g. "SLS", "PAR", "LPC"). These are short uppercase codes identifying filing entities. null if not mentioned.
- "binder_code": Binder code or binder identifier if mentioned (e.g. "C0002161", "CUMI"). These link a return to its supporting workpapers. null if not mentioned.
- "document_number": Document tracking number if mentioned (e.g. "#200", "document 12345"). null if not mentioned.
- "original_filename": File name if the user references a specific file (e.g. "depreciation.xlsx", "CT-1120CU.pdf"). null if not mentioned.
- "document_id": Document UUID(s) if mentioned. A single string if one ID, or an array of strings if multiple IDs are mentioned. null if not mentioned.
- "is_table": true if the query specifically asks about table data, numeric values in a table, or spreadsheet data. null otherwise.
- "query_type": One of "exact_lookup", "form_specific", "document_discovery", or "conceptual".
  - "exact_lookup": query contains dollar amounts ($), EIN numbers (XX-XXXXXXX), or specific line numbers (Line X).
  - "form_specific": query references a specific tax form by number.
  - "document_discovery": query asks to find documents by name, code, number, or asks what documents exist.
  - "conceptual": general question about documents or tax topics.
- "broaden_search": true if the user wants supporting documents, workpapers, backup detail, breakdowns, or asks how something was calculated or where a figure comes from. false otherwise.
- "kv_reference": If the user asks about a specific form line, part, or field, extract the reference as an object with any of these keys: "form", "part", "line". Only include keys that are mentioned. null if no specific line/field reference is present.
- "doc_type_category": What type of document the user is looking for, described naturally (e.g. "workpaper", "depreciation schedule", "compliance filing", "tax return", "apportionment spreadsheet", "trial balance"). null if the query doesn't target a specific document type. This is free-text, not a fixed list.
- "document_category": The canonical category of document the user is looking for. One of "tax_return" (filed tax forms, schedules, extensions), "tax_workpaper" (supporting schedules, depreciation, trial balances, computations, apportionment), "correspondence" (emails, memos, letters, notices), "general" (contracts, invoices, reports, other). null if the query doesn't target a specific category. IMPORTANT: this is the CATEGORY of document the user wants to find, which may differ from a specific form they mention. For example, "workpapers for Form 1120" → document_category is "tax_workpaper" (the user wants workpapers), even though Form 1120 is a tax return.
- "filter_confidence": For each non-null filter you extracted above (including document_category if non-null), indicate whether it is "required" (the user explicitly and unambiguously stated this constraint — ignoring it would change the meaning of the query) or "optional" (inferred, uncertain, or the query's core intent would survive without it). Return as an object mapping filter field names to "required" or "optional". Example: {"jurisdiction": "required", "tax_year": "required", "entity_name": "optional"}. Only include filters that have non-null values above.

IMPORTANT: If the query is about general documents (emails, memos, correspondence, engagement letters, invoices, receipts, internal communications) that do not have tax-specific attributes, leave jurisdiction, tax_year, and form_type as null. Only extract these fields when clearly present in the query. For doc_type_category, use descriptive terms like "general correspondence", "engagement letter", "memo", or "invoice" — do not force tax-related categories.

CRITICAL: Leave any filter field as null if it is not clearly and explicitly stated in the query. Do not infer, assume, or fill fields based on vague context or background knowledge. A null value is always safer than a guessed value — a hallucinated filter silently excludes relevant documents from search results. When in doubt, leave it null.

Respond with ONLY the JSON object. No markdown, no explanation."""

QUERY_ANALYSIS_MODEL = 'claude-haiku-4-5-20251001'

# Valid canonical document_category values stored in Weaviate.
# Used to validate LLM output before applying as a filter.
_VALID_DOCUMENT_CATEGORIES: set[str] = {
    'tax_return',
    'tax_workpaper',
    'correspondence',
    'general',
}


@dataclass
class SearchParameters:
    """Parameters for hybrid search based on query analysis."""

    alpha: float  # Hybrid search weight (0=keyword, 1=semantic)
    filters: dict[str, Any]  # Filters to apply (tax_year, doc_type, etc.)
    has_specific_identifiers: bool  # Whether query contains specific terms
    query_type: str = 'conceptual'  # LLM-classified or regex-derived
    broaden_search: bool = False  # Whether user wants supporting docs
    kv_reference: dict[str, str] | None = None  # Structured form/part/line ref
    entity_resolved: bool = False  # Whether entity_id was resolved via Core API
    doc_type_category: str | None = (
        None  # LLM free-text: what doc type the query targets
    )
    filter_confidence: dict[str, str] = field(
        default_factory=dict
    )  # filter → "required"/"optional"
    chat_mode: str = 'retrieval'  # retrieval | research | composition | combination
    research_filters: dict[str, Any] = field(
        default_factory=dict
    )  # jurisdiction / tax_topic / authority_type for research dispatch
    reformulated_query: str | None = None  # Mode-aware rewrite of the user query
    sub_queries: list[str] = field(
        default_factory=list
    )  # Composition-only: focused sub-queries for multi-query retrieval


@dataclass
class QueryIntent:
    """Structured query intent from analysis — wraps SearchParameters with routing info."""

    query_type: str  # exact_lookup | form_specific | document_discovery | conceptual
    alpha: float  # Dynamic alpha for hybrid search
    filters: dict[str, Any]  # Extracted metadata filters
    has_specific_identifiers: bool
    should_search_structured: bool  # Whether to also query structured KV data
    suggested_top_k: int  # Query-type-specific top_k
    broaden_search: bool = False  # LLM-determined: user wants supporting docs
    kv_reference: dict[str, str] | None = None  # LLM-extracted form/part/line ref
    token_budget: int = 20_000  # Context window budget from query type
    doc_type_category: str | None = (
        None  # LLM free-text: what doc type the query targets
    )
    filter_confidence: dict[str, str] = field(
        default_factory=dict
    )  # filter → "required"/"optional"
    chat_mode: str = 'retrieval'  # retrieval | research | composition | combination
    research_filters: dict[str, Any] = field(
        default_factory=dict
    )  # jurisdiction / tax_topic / authority_type for research dispatch
    reformulated_query: str | None = None  # Mode-aware rewrite of the user query
    sub_queries: list[str] = field(
        default_factory=list
    )  # Composition-only: focused sub-queries for multi-query retrieval

    def to_search_params(self) -> 'SearchParameters':
        """Convert to SearchParameters for backward compatibility."""
        return SearchParameters(
            alpha=self.alpha,
            filters=self.filters,
            has_specific_identifiers=self.has_specific_identifiers,
            filter_confidence=self.filter_confidence,
            chat_mode=self.chat_mode,
            research_filters=self.research_filters,
            reformulated_query=self.reformulated_query,
            sub_queries=self.sub_queries,
        )


@dataclass
class ChunkCandidate:
    """Candidate chunk from search/retrieval."""

    chunk_id: str
    document_id: str
    content: str
    parent_id: str | None
    section_header: str | None
    page_number: int | None
    doc_type: str
    tax_year: int
    score: float  # Relevance score
    entity_name: str = ''
    jurisdiction: str = ''
    original_filename: str = ''
    is_table: bool = False
    filer_code: str = ''
    binder_code: str = ''
    document_number: str = ''
    document_category: str = ''


@dataclass
class ParentContext:
    """Parent context with expanded chunks."""

    parent_id: str
    parent_content: str
    section_header: str | None
    child_chunks: list[ChunkCandidate]
    doc_type: str
    tax_year: int
    entity_name: str = ''
    original_filename: str = ''
    filer_code: str = ''
    binder_code: str = ''
    max_score: float = 0.0  # Best reranked score among child candidates


def _build_filters_from_llm(parsed: dict[str, Any]) -> dict[str, Any]:
    """Build search filters from LLM-parsed query analysis."""
    # Mapping from LLM field name to filter key (with type conversion)
    _str_fields = {
        'form_type': 'doc_type',
        'jurisdiction': 'jurisdiction',
        'entity_name': 'entity_name',
        'filer_code': 'filer_code',
        'binder_code': 'binder_code',
        'document_number': 'document_number',
        'original_filename': 'original_filename',
        'document_id': 'document_id',
    }
    filters: dict[str, Any] = {}
    if parsed.get('tax_year') is not None:
        filters['tax_year'] = int(parsed['tax_year'])
    for src, dst in _str_fields.items():
        if parsed.get(src):
            value = parsed[src]
            if dst == 'document_id':
                # LLM may return a list, a stringified list, or a single string.
                if isinstance(value, list):
                    filters[dst] = [str(v) for v in value]
                else:
                    value = str(value).strip()
                    if value.startswith('['):
                        try:
                            parsed_list = json.loads(value.replace("'", '"'))
                            if isinstance(parsed_list, list) and len(parsed_list) > 1:
                                filters[dst] = [str(v) for v in parsed_list]
                            elif (
                                isinstance(parsed_list, list) and len(parsed_list) == 1
                            ):
                                filters[dst] = str(parsed_list[0])
                            else:
                                filters[dst] = value
                        except (json.JSONDecodeError, ValueError):
                            filters[dst] = value
                    else:
                        filters[dst] = value
                continue
            value = str(value)
            if dst == 'entity_name' and settings.ENABLE_ENTITY_NAME_NORMALIZATION:
                value = normalize_entity_name(value)
            filters[dst] = value
    if parsed.get('is_table') is True:
        filters['is_table'] = True
    return filters


_VALID_CHAT_MODES: set[str] = {
    'retrieval',
    'research',
    'composition',
    'combination',
}

_VALID_AUTHORITY_TYPES: set[str] = {
    'federal_statute',
    'state_statute',
    'irs_guidance',
    'case_law',
    'treaty',
    'regulation',
}


async def _analyze_query_llm(query: str) -> SearchParameters:
    """
    Analyze query using LLM (Haiku) to extract structured search parameters.

    More robust than regex — handles natural language variations, avoids
    confusing years with form numbers, and understands context.

    Args:
        query: User query text

    Returns:
        SearchParameters with alpha, filters, and identifier flags

    Raises:
        Exception: If LLM call or JSON parsing fails (caller should fall back)
    """
    logger.info('analyzing_query_with_llm', query=query)

    from app.services.business_logic.haiku_helpers import call_haiku

    user_prompt = f'Query: "{query}"'

    response_text = await call_haiku(
        prompt=user_prompt,
        system=QUERY_ANALYSIS_SYSTEM_PROMPT,
        max_tokens=768,
        model=QUERY_ANALYSIS_MODEL,
        operation='query_analysis',
        metadata={'query': query[:200]},
    )

    parsed = parse_json_response(response_text)
    if not isinstance(parsed, dict):
        parsed = {}
    filters = _build_filters_from_llm(parsed)

    # LLM-classified fields
    query_type = parsed.get('query_type', 'conceptual')
    broaden_search = parsed.get('broaden_search', False) is True
    raw_kv = parsed.get('kv_reference')
    kv_reference = raw_kv if isinstance(raw_kv, dict) else None

    # LLM free-text doc type category
    doc_type_category = parsed.get('doc_type_category')
    if not isinstance(doc_type_category, str) or not doc_type_category.strip():
        doc_type_category = None

    # Strip tax-specific filters for general (non-tax) document queries
    raw_doc_cat_early = parsed.get('document_category')
    if isinstance(raw_doc_cat_early, str) and raw_doc_cat_early in (
        'general',
        'correspondence',
    ):
        filters.pop('jurisdiction', None)
        filters.pop('tax_year', None)

    # LLM per-filter confidence
    raw_confidence = parsed.get('filter_confidence')
    filter_confidence: dict[str, str] = {}
    if isinstance(raw_confidence, dict):
        for k, v in raw_confidence.items():
            if isinstance(v, str) and v in ('required', 'optional'):
                filter_confidence[k] = v

    # LLM-extracted canonical document_category — the prompt now asks for
    # the enum value directly, replacing the old _CATEGORY_FILTER_MAP lookup.
    if settings.ENABLE_DOC_TYPE_CATEGORY_FILTER:
        raw_doc_cat = parsed.get('document_category')
        if isinstance(raw_doc_cat, str) and raw_doc_cat in _VALID_DOCUMENT_CATEGORIES:
            filters['document_category'] = raw_doc_cat
            filter_confidence['document_category'] = filter_confidence.get(
                'document_category', 'required'
            )

    # Intent-aware doc_type dropping: when document_category and doc_type
    # conflict (e.g. user wants workpapers but doc_type is a form number),
    # drop doc_type — the form number will be matched by BM25 via content.
    if _should_drop_doc_type_filter(filters):
        dropped_doc_type = filters.pop('doc_type')
        filter_confidence.pop('doc_type', None)
        logger.info(
            'intent_aware_doc_type_dropped',
            dropped_doc_type=dropped_doc_type,
            document_category=filters.get('document_category'),
            doc_type_category=doc_type_category,
        )

    # Set alpha based on query type
    if query_type == 'exact_lookup':
        alpha = settings.EXACT_MATCH_ALPHA  # 0.3 keyword-heavy
    elif query_type in ('form_specific', 'document_discovery'):
        alpha = settings.FORM_QUERY_ALPHA  # 0.5 balanced
    else:
        alpha = settings.DEFAULT_HYBRID_ALPHA  # 0.7 vector-heavy

    # Boost keyword weight for jurisdiction + document-type queries
    if (
        alpha == settings.DEFAULT_HYBRID_ALPHA
        and filters.get('jurisdiction')
        and doc_type_category is not None
    ):
        alpha = settings.JURISDICTION_DOC_TYPE_ALPHA

    # Chat mode (flow routing) — orthogonal to query_type.
    raw_chat_mode = parsed.get('chat_mode')
    if isinstance(raw_chat_mode, str) and raw_chat_mode in _VALID_CHAT_MODES:
        chat_mode = raw_chat_mode
    else:
        chat_mode = 'retrieval'

    # Kill switch — never let research/combination escape when disabled.
    if not settings.ENABLE_RESEARCH_AGENT and chat_mode in ('research', 'combination'):
        chat_mode = 'retrieval'

    # Research filters — only meaningful when chat_mode wants research.
    research_filters: dict[str, Any] = {}
    raw_research = parsed.get('research_filters')
    if chat_mode in ('research', 'combination') and isinstance(raw_research, dict):
        for key in ('jurisdiction', 'tax_topic', 'authority_type'):
            value = raw_research.get(key)
            if isinstance(value, str) and value.strip():
                cleaned = value.strip()
                if key == 'authority_type' and cleaned not in _VALID_AUTHORITY_TYPES:
                    continue
                research_filters[key] = cleaned

    # Reformulated query — fall back to the raw query if missing/blank.
    raw_reformulated = parsed.get('reformulated_query')
    if isinstance(raw_reformulated, str) and raw_reformulated.strip():
        reformulated_query = raw_reformulated.strip()
    else:
        reformulated_query = query

    # Sub-queries — only respected for composition mode.
    sub_queries: list[str] = []
    raw_sub_queries = parsed.get('sub_queries')
    if chat_mode == 'composition' and isinstance(raw_sub_queries, list):
        for item in raw_sub_queries:
            if isinstance(item, str) and item.strip():
                sub_queries.append(item.strip())
            if len(sub_queries) >= 5:
                break

    logger.info(
        'llm_query_analyzed',
        alpha=alpha,
        filters=filters,
        query_type=query_type,
        broaden_search=broaden_search,
        kv_reference=kv_reference,
        doc_type_category=doc_type_category,
        document_category_filter=filters.get('document_category'),
        filter_confidence=filter_confidence,
        chat_mode=chat_mode,
        research_filters=research_filters,
        reformulated_query=reformulated_query,
        sub_queries_count=len(sub_queries),
    )

    return SearchParameters(
        alpha=alpha,
        filters=filters,
        has_specific_identifiers=query_type != 'conceptual',
        query_type=query_type,
        broaden_search=broaden_search,
        kv_reference=kv_reference,
        doc_type_category=doc_type_category,
        filter_confidence=filter_confidence,
        chat_mode=chat_mode,
        research_filters=research_filters,
        reformulated_query=reformulated_query,
        sub_queries=sub_queries,
    )


async def _analyze_query(query: str) -> SearchParameters:
    """Analyze query using Haiku to extract structured search parameters."""
    return await _analyze_query_llm(query)


# ---------------------------------------------------------------------------
# Dynamic alpha prompt — only used for genuinely ambiguous cases
# ---------------------------------------------------------------------------
DYNAMIC_ALPHA_PROMPT = """\
You are a search parameter optimizer for a tax document retrieval system.

Given this user query, determine the optimal balance between keyword matching \
and semantic search.

Query: "{query}"
Detected query type: {query_type}
Detected filters: {filters}

Return a JSON object with:
- "alpha": float between 0.0 (pure keyword/BM25) and 1.0 (pure semantic/vector)

Guidelines:
- Exact values ($amounts, EINs, line numbers): alpha 0.2-0.3
- Specific form references: alpha 0.4-0.5
- Entity + jurisdiction queries: alpha 0.4-0.5
- Document discovery (what documents exist): alpha 0.5-0.6
- Conceptual questions about tax topics: alpha 0.7-0.8
- Vague questions with no identifiers: alpha 0.8-0.9

Return ONLY the JSON object."""


async def _compute_dynamic_alpha(
    query: str,
    query_type: str,
    filters: dict[str, Any],
    base_alpha: float,
    doc_type_category: str | None = None,
) -> float:
    """Compute alpha dynamically based on query intent analysis.

    When ENABLE_CONTINUOUS_ALPHA is True, uses a continuous function that
    adjusts alpha based on the number and type of identifiers in the query
    instead of discrete caps.

    When ENABLE_DEFAULT_DYNAMIC_ALPHA is True, Haiku is called for ALL
    queries. Static identifier caps and doc_type_category cap still apply
    first as guardrails; Haiku refines the final value.

    When ENABLE_DEFAULT_DYNAMIC_ALPHA is False, preserves legacy behavior:
    Haiku is only called for the narrow ambiguous case (conceptual +
    identifiers + alpha >= 0.6).

    On Haiku failure, falls back to the rule-based alpha.
    """
    alpha = base_alpha

    # Rule-based adjustments
    identifier_count = sum(
        1
        for k in (
            'doc_type',
            'entity_name',
            'filer_code',
            'binder_code',
            'document_number',
            'original_filename',
            'document_id',
        )
        if filters.get(k)
    )

    if settings.ENABLE_CONTINUOUS_ALPHA:
        # Phase 7: Continuous alpha adjustment instead of discrete caps
        # Each signal nudges alpha toward keyword-heavy (lower alpha)
        has_dollar = bool(re.search(r'\$[\d,]+', query))
        has_form = bool(filters.get('doc_type'))

        alpha -= 0.05 * identifier_count  # more identifiers → more keyword
        alpha -= 0.10 * int(has_dollar)  # dollar amounts are exact-match
        alpha -= 0.05 * int(has_form)  # form numbers benefit from keywords
        alpha -= 0.05 * int(doc_type_category is not None)
        alpha = max(0.15, min(0.85, alpha))

        logger.debug(
            'continuous_alpha_computed',
            base=base_alpha,
            identifiers=identifier_count,
            has_dollar=has_dollar,
            has_form=has_form,
            doc_type_category=doc_type_category,
            result=alpha,
        )
    else:
        # Legacy: discrete caps
        if identifier_count >= _IDENTIFIER_HIGH_COUNT:
            alpha = min(alpha, 0.4)
        elif identifier_count >= _IDENTIFIER_MEDIUM_COUNT:
            alpha = min(alpha, 0.5)

        if doc_type_category is not None:
            alpha = min(alpha, settings.STRUCTURED_CONTENT_ALPHA)
            logger.debug(
                'doc_type_category_alpha_cap',
                query_type=query_type,
                doc_type_category=doc_type_category,
                capped_alpha=alpha,
            )

    # Determine whether to call Haiku for dynamic alpha
    should_call_haiku = False
    if settings.ENABLE_DEFAULT_DYNAMIC_ALPHA:
        should_call_haiku = True
    elif settings.ENABLE_DYNAMIC_ALPHA:
        # Legacy narrow trigger
        should_call_haiku = (
            query_type == 'conceptual'
            and identifier_count >= 1
            and base_alpha >= _AMBIGUOUS_MIN_ALPHA
        )

    if should_call_haiku:
        try:
            from app.services.business_logic.haiku_helpers import call_haiku

            prompt = DYNAMIC_ALPHA_PROMPT.format(
                query=query,
                query_type=query_type,
                filters=json.dumps(filters, default=str),
            )
            response = await call_haiku(
                prompt,
                max_tokens=64,
                model=settings.FORM_DETECTION_MODEL,
                operation='dynamic_alpha_tuning',
                metadata={
                    'query_type': query_type,
                    'identifier_count': identifier_count,
                },
            )
            if response:
                parsed = parse_json_response(response)
                if not isinstance(parsed, dict):
                    parsed = {}
                haiku_alpha = float(parsed.get('alpha', alpha))
                alpha = max(0.0, min(1.0, haiku_alpha))
                logger.info(
                    'dynamic_alpha_from_haiku',
                    query_type=query_type,
                    base_alpha=base_alpha,
                    haiku_alpha=alpha,
                )
        except Exception:
            logger.debug('dynamic_alpha_haiku_fallback', base_alpha=alpha)

    return alpha


async def _dispatch_query(query: str) -> QueryIntent:
    """Analyze query and dispatch to appropriate search strategy.

    Replaces the old _analyze_query → SearchParameters flow with a
    richer QueryIntent that includes structured search routing and
    per-query-type top_k.

    Args:
        query: User query text

    Returns:
        QueryIntent with all search parameters and routing decisions
    """
    # Step 1: Extract filters and classify query type (LLM or regex fallback)
    search_params = await _analyze_query(query)

    # Step 2: Use LLM-classified query_type directly
    query_type = search_params.query_type

    # Step 3: Dynamic alpha computation
    if settings.ENABLE_DYNAMIC_ALPHA:
        alpha = await _compute_dynamic_alpha(
            query,
            query_type,
            search_params.filters,
            search_params.alpha,
            doc_type_category=search_params.doc_type_category,
        )
    else:
        alpha = search_params.alpha

    # Step 4: Structured search routing — triggered by kv_reference presence
    should_search_structured = search_params.kv_reference is not None

    # Step 5: Per-query-type top_k
    if query_type == 'document_discovery':
        suggested_top_k = 50
    elif query_type == 'exact_lookup':
        suggested_top_k = 20
    else:
        suggested_top_k = settings.HYBRID_SEARCH_TOP_K

    # Composition mode needs broad coverage — bump top_k floor.
    if search_params.chat_mode == 'composition':
        suggested_top_k = max(suggested_top_k, settings.HYBRID_SEARCH_TOP_K * 2)

    # Step 6: Deterministic token budget (retained on QueryIntent for
    # back-compat consumers, but no longer used by the retrieve-only flow).
    token_budget = 20_000

    intent = QueryIntent(
        query_type=query_type,
        alpha=alpha,
        filters=search_params.filters,
        has_specific_identifiers=search_params.has_specific_identifiers,
        should_search_structured=should_search_structured,
        suggested_top_k=suggested_top_k,
        broaden_search=search_params.broaden_search,
        kv_reference=search_params.kv_reference,
        token_budget=token_budget,
        doc_type_category=search_params.doc_type_category,
        filter_confidence=search_params.filter_confidence,
        chat_mode=search_params.chat_mode,
        research_filters=search_params.research_filters,
        reformulated_query=search_params.reformulated_query,
        sub_queries=search_params.sub_queries,
    )

    logger.info(
        'query_dispatched',
        query_type=intent.query_type,
        alpha=intent.alpha,
        filters=intent.filters,
        should_search_structured=intent.should_search_structured,
        suggested_top_k=intent.suggested_top_k,
        broaden_search=intent.broaden_search,
        kv_reference=intent.kv_reference,
        token_budget=intent.token_budget,
        chat_mode=intent.chat_mode,
        research_filters=intent.research_filters,
        reformulated_query=intent.reformulated_query,
        sub_queries_count=len(intent.sub_queries),
    )

    return intent


async def _get_query_embedding(query: str) -> list[float]:
    """
    Step 3: Generate query embedding using VoyageAI with Redis cache.

    Checks Redis cache first to avoid redundant API calls.
    Uses voyage-finance-2 model with input_type="query" for asymmetric search.

    Args:
        query: User query text

    Returns:
        Embedding vector as list of floats

    Raises:
        ValueError: If VOYAGE_AI_API_KEY is not configured
    """
    if not settings.VOYAGE_AI_API_KEY:
        msg = 'VOYAGE_AI_API_KEY not configured'
        raise ValueError(msg)

    # Generate cache key from query hash
    query_hash = hashlib.sha256(query.encode()).hexdigest()
    cache_key = f'query_embedding:{query_hash}'

    # Try to get from Redis cache
    try:
        redis_client = await aioredis.from_url(
            settings.CELERY_BROKER_URL, decode_responses=False
        )
        cached_embedding = await redis_client.get(cache_key)

        if cached_embedding:
            logger.info('query_embedding_cache_hit', query_hash=query_hash)
            embedding = json.loads(cached_embedding)
            await redis_client.close()
            return embedding

        logger.info('query_embedding_cache_miss', query_hash=query_hash)

    except Exception as e:
        logger.warning('redis_cache_error', error=str(e))
        redis_client = None

    # Generate embedding with VoyageAI
    logger.info('generating_query_embedding', query=query[:100])

    async with langfuse_generation(
        name='query_embedding',
        model=settings.VOYAGE_EMBEDDING_MODEL,
        input_payload={'query': query},
        model_parameters={'input_type': 'query'},
        metadata={'query_hash': query_hash},
    ) as gen:
        client = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
        result = client.embed(
            texts=[query],
            model=settings.VOYAGE_EMBEDDING_MODEL,
            input_type='query',  # Asymmetric search - query side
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

    # Cache the embedding
    if redis_client:
        try:
            await redis_client.set(cache_key, json.dumps(embedding), ex=REDIS_CACHE_TTL)
            logger.info('query_embedding_cached', query_hash=query_hash)
        except Exception as e:
            logger.warning('redis_cache_set_error', error=str(e))
        finally:
            await redis_client.close()

    logger.info(
        'query_embedding_generated',
        embedding_dimension=len(embedding),
    )

    return embedding


_ENTITY_RESOLVE_CACHE_TTL = 3600  # 1 hour


async def _try_alias_lookup(
    client,
    alias: str,
    organization_id: str,
    alias_type: str,
) -> str | None:
    """Single alias lookup against Core API, returning entityId or None."""
    try:
        response = await client.get(
            endpoint='/api/v1/entity-aliases/fetch',
            params={
                'alias': alias,
                'organizationId': organization_id,
                'aliasType': alias_type,
            },
        )
        return (response.get('data') or {}).get('entityId')
    except Exception:
        return None


_LEGAL_SUFFIXES = re.compile(
    r',?\s+(?:LLC|Inc\.?|Corp\.?|Corporation|LP|LLP|Ltd\.?|L\.L\.C\.?|'
    r'P\.?C\.?|Co\.?|Company|Group|Holdings|Partners|'
    r'L\.?P\.?|Limited\s+Partnership)\s*$',
    re.IGNORECASE,
)


def _normalize_entity_name_for_lookup(name: str) -> str:
    """Normalize an entity name for fuzzy lookup.

    Strips legal suffixes, punctuation, and normalizes whitespace.
    """
    normalized = _LEGAL_SUFFIXES.sub('', name)
    normalized = re.sub(r"[^\w\s\-']", '', normalized)
    return ' '.join(normalized.split()).strip()


async def _resolve_query_entity(
    entity_name: str | None,
    filer_code: str | None,
    organization_id: str,
) -> str | None:
    """Resolve a query-time entity name or filer code to a resolved_entity_id.

    Calls Core API exact-match alias lookup for filer_code and entity_name
    (trying full_name then abbreviation). Falls back to normalized name
    variants (stripped legal suffixes) if exact matches fail.
    Results are cached in Redis.

    Returns the resolved entity_id, or None if no match is found.
    """
    if not settings.CORE_API_BASE_URL or not settings.ENABLE_QUERY_ENTITY_RESOLUTION:
        return None
    if not entity_name and not filer_code:
        return None

    # Check Redis cache (key covers both inputs)
    cache_key = (
        f'entity_resolve:{organization_id}:{filer_code or ""}:{entity_name or ""}'
    )
    redis_client = None
    try:
        redis_client = await aioredis.from_url(
            settings.CELERY_BROKER_URL, decode_responses=True
        )
        cached = await redis_client.get(cache_key)
        if cached is not None:
            logger.debug('query_entity_cache_hit', cache_key=cache_key)
            return cached if cached != '' else None
    except Exception:
        redis_client = None

    resolved_id: str | None = None
    client = CoreAPIClient()

    # 1. Try filer_code exact match
    if filer_code:
        resolved_id = await _try_alias_lookup(
            client, filer_code, organization_id, 'filer_code'
        )

    # 2. Try entity_name as full_name, then abbreviation
    if entity_name and not resolved_id:
        for alias_type in ('full_name', 'abbreviation'):
            resolved_id = await _try_alias_lookup(
                client, entity_name, organization_id, alias_type
            )
            if resolved_id:
                break

    # 3. Try normalized entity_name (stripped legal suffixes, punctuation)
    if entity_name and not resolved_id:
        normalized = _normalize_entity_name_for_lookup(entity_name)
        if normalized and normalized.lower() != entity_name.lower():
            for alias_type in ('full_name', 'abbreviation'):
                resolved_id = await _try_alias_lookup(
                    client, normalized, organization_id, alias_type
                )
                if resolved_id:
                    logger.info(
                        'entity_resolved_via_normalization',
                        original=entity_name,
                        normalized=normalized,
                        resolved_entity_id=resolved_id,
                    )
                    break

    # Cache result (empty string = negative cache to avoid repeated misses)
    if redis_client:
        try:
            await redis_client.set(
                cache_key, resolved_id or '', ex=_ENTITY_RESOLVE_CACHE_TTL
            )
        except Exception:
            pass
        finally:
            await redis_client.close()

    if resolved_id:
        logger.info(
            'query_entity_resolved',
            entity_name=entity_name,
            filer_code=filer_code,
            resolved_entity_id=resolved_id,
        )

    return resolved_id


def _dump_weaviate_filter(f) -> dict | str | None:
    """Recursively serialize a Weaviate filter tree for logging."""
    if f is None:
        return None
    name = type(f).__name__
    if name == '_FilterValue':
        return {'prop': f.target, 'op': f.operator.value, 'val': f.value}
    if name in ('_FilterAnd', '_FilterOr'):
        return {name: [_dump_weaviate_filter(sf) for sf in f.filters]}
    return repr(f)


def _build_search_filters(
    search_params: SearchParameters, *, entity_resolved: bool = False
):
    """
    Build Weaviate query filters from search parameters.

    Args:
        search_params: Search parameters with filters
        entity_resolved: When True and entity_id is present, use exact entity_id
            match only (no OR with entity_name/filer_code text matching).

    Returns:
        Combined Weaviate filter object or None
    """
    filters_list = []

    # Only retrieve Level 2 chunks
    filters_list.append(
        weaviate.classes.query.Filter.by_property(_ws.PROP_CHUNK_LEVEL).equal(
            CHUNK_LEVEL_TEXT
        )
    )

    # Simple property filters (like = wildcard match, equal = exact match)
    _simple_filters = {
        _ws.PROP_DOC_TYPE: 'like',
        _ws.PROP_BINDER_CODE: 'like',
        _ws.PROP_DOCUMENT_NUMBER: 'like',
        _ws.PROP_ORIGINAL_FILENAME: 'like',
        _ws.PROP_TAX_YEAR: 'equal',
        _ws.PROP_DOCUMENT_CATEGORY: 'equal',
    }
    for key, match_type in _simple_filters.items():
        if key in search_params.filters:
            prop = weaviate.classes.query.Filter.by_property(key)
            val = search_params.filters[key]
            if match_type == 'like':
                filters_list.append(prop.like(f'*{val}*'))
            else:
                filters_list.append(prop.equal(val))

    # document_id: supports single string or list of IDs (OR filter).
    if _ws.PROP_DOCUMENT_ID in search_params.filters:
        doc_id_val = search_params.filters[_ws.PROP_DOCUMENT_ID]
        if isinstance(doc_id_val, list):
            doc_id_filters = [
                weaviate.classes.query.Filter.by_property(_ws.PROP_DOCUMENT_ID).equal(
                    did
                )
                for did in doc_id_val
            ]
            if doc_id_filters:
                filters_list.append(reduce(or_, doc_id_filters))
        else:
            filters_list.append(
                weaviate.classes.query.Filter.by_property(_ws.PROP_DOCUMENT_ID).equal(
                    doc_id_val
                )
            )

    if _ws.PROP_JURISDICTION in search_params.filters:
        from app.services.business_logic.jurisdiction_utils import ABBREV_TO_FULL

        jurisdiction_value = search_params.filters[_ws.PROP_JURISDICTION]
        full_name = ABBREV_TO_FULL.get(jurisdiction_value, jurisdiction_value)
        # OR: match old TEXT field OR new TEXT_ARRAY field (backward compat).
        # The jurisdictions array provides precise per-chunk state matching, so
        # umbrella (multi-state/various) docs are excluded at L0 to keep the
        # candidate pool clean. They are re-admitted at L1.5 via the
        # _include_umbrella_jurisdiction sentinel set by the relaxation cascade.
        old_filter = weaviate.classes.query.Filter.by_property(
            _ws.PROP_JURISDICTION
        ).like(f'*{jurisdiction_value}*')
        new_filter = weaviate.classes.query.Filter.by_property(
            _ws.PROP_JURISDICTIONS
        ).contains_any([full_name, jurisdiction_value])
        jurisdiction_filter = old_filter | new_filter

        if search_params.filters.get('_include_umbrella_jurisdiction'):
            umbrella_filter = weaviate.classes.query.Filter.by_property(
                _ws.PROP_JURISDICTION
            ).like('*multi*') | weaviate.classes.query.Filter.by_property(
                _ws.PROP_JURISDICTION
            ).like('*various*')
            jurisdiction_filter = jurisdiction_filter | umbrella_filter

        filters_list.append(jurisdiction_filter)

    # Entity filtering: when entity_id was resolved via Core API, use exact
    # entity_id match only. Otherwise, fall back to OR of entity_id +
    # entity_name + filer_code text matching for backward compatibility.
    if entity_resolved and _ws.PROP_ENTITY_ID in search_params.filters:
        filters_list.append(
            weaviate.classes.query.Filter.by_property(_ws.PROP_ENTITY_ID).equal(
                search_params.filters[_ws.PROP_ENTITY_ID]
            )
        )
    else:
        entity_sub_filters = []
        if _ws.PROP_ENTITY_ID in search_params.filters:
            entity_sub_filters.append(
                weaviate.classes.query.Filter.by_property(_ws.PROP_ENTITY_ID).equal(
                    search_params.filters[_ws.PROP_ENTITY_ID]
                )
            )
        for _ekey in (_ws.PROP_ENTITY_NAME, _ws.PROP_FILER_CODE):
            if _ekey in search_params.filters:
                entity_sub_filters.append(
                    weaviate.classes.query.Filter.by_property(_ekey).like(
                        f'*{search_params.filters[_ekey]}*'
                    )
                )
        if entity_sub_filters:
            filters_list.append(reduce(or_, entity_sub_filters))

    if search_params.filters.get(_ws.PROP_IS_TABLE) is True:
        filters_list.append(
            weaviate.classes.query.Filter.by_property(_ws.PROP_IS_TABLE).equal(True)
        )

    # Combine filters with AND
    if len(filters_list) > 1:
        combined_filter = filters_list[0]
        for f in filters_list[1:]:
            combined_filter = combined_filter & f
    else:
        combined_filter = filters_list[0] if filters_list else None

    logger.info(
        'weaviate_filter_constructed',
        input_filters=search_params.filters,
        entity_resolved=entity_resolved,
        filter_tree=_dump_weaviate_filter(combined_filter),
    )

    return combined_filter


def _extract_matching_items(objects, kv_reference: dict[str, str] | None) -> list[str]:
    """Extract and format structured data items matching the kv_reference."""
    target_line = kv_reference.get('line') if kv_reference else None
    target_part = kv_reference.get('part') if kv_reference else None
    results: list[str] = []
    for obj in objects:
        props = _ws.unpack_chunk_properties(obj)
        sd_json = props[_ws.PROP_STRUCTURED_DATA]
        if not sd_json:
            continue

        try:
            items = json.loads(sd_json)
        except json.JSONDecodeError:
            continue

        for item in items:
            if not isinstance(item, dict):
                continue
            if target_line and item.get('line', '') != target_line:
                continue
            if target_part and item.get('part', '') != target_part:
                continue

            doc_type = item.get('form', props[_ws.PROP_DOC_TYPE])
            part = item.get('part', '')
            line = item.get('line', '')
            desc = item.get('description', '')
            value = item.get('value', '')

            results.append(f'[{doc_type} {part} Line {line}] {desc}: {value}')

    return results


async def _search_structured_data(
    search_params: SearchParameters,
    organization_id: str,
    kv_reference: dict[str, str] | None = None,
    tenant_collection: Any | None = None,
) -> str:
    """Search for structured KV data matching the kv_reference.

    Queries Weaviate for chunks with populated structured_data fields,
    then searches the JSON for matching line/part items.

    Args:
        search_params: Search parameters with metadata filters
        organization_id: Tenant ID
        kv_reference: LLM-extracted form/part/line reference
        tenant_collection: Pre-connected tenant collection from caller.
            When provided, skips client creation (caller manages lifecycle).

    Returns:
        Formatted structured data context string, or empty string.
    """
    owns_client = tenant_collection is None
    client = None
    try:
        if owns_client:
            client = create_weaviate_client()
            collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
            ensure_tenant_ready(collection, organization_id)
            tenant_collection = collection.with_tenant(organization_id)

        # Build filters: chunk_level=2 + any metadata filters
        filters_list = [
            weaviate.classes.query.Filter.by_property(_ws.PROP_CHUNK_LEVEL).equal(
                CHUNK_LEVEL_TEXT
            ),
        ]

        if 'tax_year' in search_params.filters:
            filters_list.append(
                weaviate.classes.query.Filter.by_property(_ws.PROP_TAX_YEAR).equal(
                    search_params.filters['tax_year']
                )
            )
        if 'doc_type' in search_params.filters:
            filters_list.append(
                weaviate.classes.query.Filter.by_property(_ws.PROP_DOC_TYPE).like(
                    f'*{search_params.filters["doc_type"]}*'
                )
            )

        combined_filter = filters_list[0]
        for f in filters_list[1:]:
            combined_filter = combined_filter & f

        # Fetch chunks with structured_data
        results = tenant_collection.query.fetch_objects(
            filters=combined_filter,
            limit=50,
            return_properties=[
                _ws.PROP_CHUNK_ID,
                _ws.PROP_STRUCTURED_DATA,
                _ws.PROP_DOC_TYPE,
                _ws.PROP_TAX_YEAR,
            ],
        )

        structured_results = _extract_matching_items(results.objects, kv_reference)

        if structured_results:
            return (
                '\n--- Structured Data Lookup Results ---\n'
                + '\n'.join(structured_results[:20])
                + '\n--- End Structured Data ---\n'
            )

    except Exception as e:
        logger.warning('structured_data_search_failed', error=str(e))
        return ''
    else:
        return ''
    finally:
        if owns_client and client is not None:
            client.close()


def _convert_to_chunk_candidate(obj) -> ChunkCandidate:
    """
    Convert Weaviate response object to ChunkCandidate.

    Args:
        obj: Weaviate query response object

    Returns:
        ChunkCandidate object
    """
    props = _ws.unpack_chunk_properties(obj)
    return ChunkCandidate(
        chunk_id=props[_ws.PROP_CHUNK_ID],
        document_id=props[_ws.PROP_DOCUMENT_ID],
        content=props[_ws.PROP_CONTENT],
        parent_id=props[_ws.PROP_PARENT_ID] or None,
        section_header=props[_ws.PROP_SECTION_HEADER] or None,
        page_number=props[_ws.PROP_PAGE_NUMBER] or None,
        doc_type=props[_ws.PROP_DOC_TYPE],
        tax_year=props[_ws.PROP_TAX_YEAR],
        score=(
            obj.metadata.score
            if obj.metadata and obj.metadata.score is not None
            else 0.0
        ),
        entity_name=props[_ws.PROP_ENTITY_NAME],
        jurisdiction=props[_ws.PROP_JURISDICTION],
        original_filename=props[_ws.PROP_ORIGINAL_FILENAME],
        is_table=props[_ws.PROP_IS_TABLE],
        filer_code=props[_ws.PROP_FILER_CODE],
        binder_code=props[_ws.PROP_BINDER_CODE],
        document_number=props[_ws.PROP_DOCUMENT_NUMBER],
        document_category=props[_ws.PROP_DOCUMENT_CATEGORY],
    )


async def _hybrid_search(
    query_embedding: list[float],
    search_params: SearchParameters,
    organization_id: str,
    query_text: str,
    top_k: int = 30,
    tenant_collection: Any | None = None,
) -> list[ChunkCandidate]:
    """
    Step 4: Execute hybrid search on Weaviate.

    Combines vector similarity with BM25 keyword matching.
    Queries tenant-scoped collections with multi-tenant isolation.

    Args:
        query_embedding: Query embedding vector from VoyageAI
        search_params: Search parameters from query analysis
        organization_id: Organization ID (used as tenant)
        query_text: Original query text for BM25
        top_k: Number of candidates to retrieve (default: 50)
        tenant_collection: Pre-connected tenant collection from caller.
            When provided, skips client creation (caller manages lifecycle).

    Returns:
        List of ChunkCandidate objects sorted by relevance

    Raises:
        ValueError: If Weaviate URL is not configured
    """
    logger.info(
        'executing_hybrid_search',
        alpha=search_params.alpha,
        filters=search_params.filters,
        top_k=top_k,
        organization_id=organization_id,
    )

    owns_client = tenant_collection is None
    client = None
    all_candidates: list[ChunkCandidate] = []

    try:
        if owns_client:
            client = create_weaviate_client()
            collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
            ensure_tenant_ready(collection, organization_id)
            tenant_collection = collection.with_tenant(organization_id)

        combined_filter = _build_search_filters(
            search_params, entity_resolved=search_params.entity_resolved
        )

        # Search the organization tenant
        logger.info('searching_tenant', tenant_id=organization_id)

        # Execute hybrid search
        # Phase 5: Route BM25 to content_searchable when separate fields are enabled
        hybrid_kwargs: dict[str, Any] = {
            'query': query_text,
            'vector': query_embedding,
            'target_vector': 'default',
            'alpha': search_params.alpha,
            'limit': top_k,
            'filters': combined_filter,
            'return_metadata': weaviate.classes.query.MetadataQuery(score=True),
            # Explicit query_properties to exclude TEXT_ARRAY properties
            # (jurisdictions) whose roaringset index is incompatible with
            # BM25's WAND algorithm.
            'query_properties': _BM25_QUERY_PROPERTIES,
        }

        try:
            response = tenant_collection.query.hybrid(**hybrid_kwargs)
        except weaviate.exceptions.WeaviateQueryError as exc:
            # Existing collections may still have a searchable index on
            # TEXT_ARRAY properties (jurisdictions), causing BM25's WAND
            # algorithm to crash with "got roaringset".  Fall back to
            # pure vector search (alpha=1.0) to skip BM25 entirely.
            if 'roaringset' in str(exc):
                logger.warning(
                    'hybrid_search_wand_roaringset_fallback',
                    alpha=search_params.alpha,
                    filters=search_params.filters,
                )
                hybrid_kwargs['alpha'] = 1.0
                response = tenant_collection.query.hybrid(**hybrid_kwargs)
            else:
                raise

        # Convert to ChunkCandidate objects
        all_candidates.extend(
            _convert_to_chunk_candidate(obj) for obj in response.objects
        )

        logger.info(
            'tenant_search_complete',
            tenant_id=organization_id,
            num_results=len(response.objects),
        )

    finally:
        if owns_client and client is not None:
            client.close()

    # Sort all candidates by score (descending)
    all_candidates.sort(key=lambda c: c.score, reverse=True)

    # Take top_k from all candidates
    final_candidates = all_candidates[:top_k]

    doc_id_counts: dict[str, int] = {}
    category_counts: dict[str, int] = {}
    candidate_details: list[dict[str, Any]] = []
    for c in final_candidates:
        doc_id_counts[c.document_id] = doc_id_counts.get(c.document_id, 0) + 1
        cat = c.document_category or c.doc_type or 'unknown'
        category_counts[cat] = category_counts.get(cat, 0) + 1
        candidate_details.append(
            {
                'doc_id': c.document_id,
                'category': c.document_category,
                'doc_type': c.doc_type,
                'score': round(c.score, 4),
            }
        )

    logger.info(
        'hybrid_search_complete',
        total_candidates=len(final_candidates),
        unique_documents=len(doc_id_counts),
        document_ids=doc_id_counts,
        category_breakdown=category_counts,
        candidates=candidate_details,
    )

    return final_candidates


async def _multi_query_hybrid_search(
    sub_queries: list[str],
    search_params: SearchParameters,
    organization_id: str,
    top_k_per_query: int,
    tenant_collection: Any,
) -> list[ChunkCandidate]:
    """
    Multi-query hybrid search for composition mode.

    Embeds each sub-query in parallel, runs `_hybrid_search` per sub-query
    against the same shared search_params (filters / alpha), then merges the
    candidate sets by chunk_id keeping the maximum score across sub-queries.

    Args:
        sub_queries: 2-5 focused sub-queries decomposing the umbrella ask.
        search_params: Shared filters/alpha (same as the umbrella query would use).
        organization_id: Tenant id.
        top_k_per_query: Top_k applied to each individual sub-query search.
        tenant_collection: Shared tenant collection (caller manages lifecycle).

    Returns:
        Merged ChunkCandidate list, sorted by score descending. Empty if all
        sub-queries returned no results.
    """
    if not sub_queries:
        return []

    # Parallel embed all sub-queries.
    embeddings = await asyncio.gather(*[_get_query_embedding(sq) for sq in sub_queries])

    # Parallel hybrid search per sub-query.
    search_results = await asyncio.gather(
        *[
            _hybrid_search(
                query_embedding=emb,
                search_params=search_params,
                organization_id=organization_id,
                query_text=sq,
                top_k=top_k_per_query,
                tenant_collection=tenant_collection,
            )
            for sq, emb in zip(sub_queries, embeddings, strict=True)
        ]
    )

    # Merge by chunk_id, keeping the highest score across sub-queries.
    merged: dict[str, ChunkCandidate] = {}
    for candidates in search_results:
        for c in candidates:
            existing = merged.get(c.chunk_id)
            if existing is None or c.score > existing.score:
                merged[c.chunk_id] = c

    merged_list = sorted(merged.values(), key=lambda c: c.score, reverse=True)

    logger.info(
        'multi_query_hybrid_search_complete',
        num_sub_queries=len(sub_queries),
        per_query_counts=[len(r) for r in search_results],
        merged_candidate_count=len(merged_list),
        top_k_per_query=top_k_per_query,
    )

    return merged_list


async def _rerank_candidates(
    query: str, candidates: list[ChunkCandidate], top_k: int = 10
) -> list[ChunkCandidate]:
    """
    Step 5: Re-rank candidates using VoyageAI's rerank model.

    Uses a cross-encoder to score each candidate on direct relevance to query.

    Args:
        query: User query text
        candidates: List of candidate chunks from hybrid search
        top_k: Number of top candidates to return after re-ranking (default: 10)

    Returns:
        List of re-ranked ChunkCandidate objects (top_k)

    Raises:
        ValueError: If VOYAGE_AI_API_KEY is not configured
    """
    if not settings.VOYAGE_AI_API_KEY:
        msg = 'VOYAGE_AI_API_KEY not configured'
        raise ValueError(msg)

    if not candidates:
        return []

    logger.info('reranking_candidates', num_candidates=len(candidates), top_k=top_k)

    # Prepare documents for reranking
    documents = [c.content for c in candidates]

    # Use VoyageAI rerank
    async with langfuse_generation(
        name='semantic_reranking',
        model='rerank-2',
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
            model='rerank-2',
            top_k=top_k,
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

    # Map reranked results back to candidates
    reranked_candidates = []
    for result in rerank_result.results:
        # result.index refers to the original position in documents list
        original_candidate = candidates[result.index]
        # Update score with rerank score
        original_candidate.score = result.relevance_score
        reranked_candidates.append(original_candidate)

    rerank_details: list[dict[str, Any]] = []
    rerank_category_counts: dict[str, int] = {}
    for c in reranked_candidates:
        cat = c.document_category or c.doc_type or 'unknown'
        rerank_category_counts[cat] = rerank_category_counts.get(cat, 0) + 1
        rerank_details.append(
            {
                'doc_id': c.document_id,
                'category': c.document_category,
                'doc_type': c.doc_type,
                'score': round(c.score, 4),
            }
        )

    # Which doc_ids were in the input but dropped by the reranker?
    input_doc_ids = {c.document_id for c in candidates}
    surviving_doc_ids = {c.document_id for c in reranked_candidates}
    dropped_doc_ids = input_doc_ids - surviving_doc_ids

    logger.info(
        'reranking_complete',
        num_input=len(candidates),
        num_reranked=len(reranked_candidates),
        category_breakdown=rerank_category_counts,
        dropped_document_ids=list(dropped_doc_ids),
        candidates=rerank_details,
    )

    return reranked_candidates


def _classify_result_type(doc_type: str) -> str:
    """Classify a doc_type as 'return' or 'workpaper'.

    Returns 'return' if doc_type matches a form/schedule pattern,
    'workpaper' otherwise.
    """
    if not doc_type:
        return 'workpaper'
    if re.match(r'(Form|Schedule)\s+', doc_type, re.IGNORECASE):
        return 'return'
    if re.match(r'(CT-?\d|[0-9]{4})', doc_type):
        return 'return'
    return 'workpaper'


# Canonical document_category → _classify_result_type output.
# Used by _should_drop_doc_type_filter to detect mismatches between the
# user-intended document category and the inferred type of the doc_type value.
_CATEGORY_TO_RESULT_TYPE: dict[str, str] = {
    'tax_return': 'return',
    'tax_workpaper': 'workpaper',
    'correspondence': 'correspondence',
    'general': 'general',
}


def _should_drop_doc_type_filter(filters: dict[str, Any]) -> bool:
    """Check whether the doc_type filter conflicts with the user's intended category.

    When document_category and doc_type are both present but disagree (e.g. user
    wants workpapers but doc_type is a form number like "1120"), the doc_type
    filter would incorrectly exclude supporting documents.  The form number is
    still in the query text and will be matched by BM25 via content_searchable.
    """
    if not settings.ENABLE_INTENT_AWARE_DOC_TYPE_FILTER:
        return False
    doc_type = filters.get('doc_type')
    document_category = filters.get('document_category')
    if not doc_type or not document_category:
        return False
    inferred = _classify_result_type(doc_type)
    expected = _CATEGORY_TO_RESULT_TYPE.get(document_category)
    return expected is not None and inferred != expected


# Keyword → canonical document_category mapping for broadening filter inference.
# Used when type_mismatch broadening needs to filter by category instead of
# the raw (possibly empty) doc_type string.
_DOC_TYPE_TO_CATEGORY: dict[str, str] = {
    'workpaper': 'tax_workpaper',
    'tax_workpaper': 'tax_workpaper',
    'return': 'tax_return',
    'tax_return': 'tax_return',
    'correspondence': 'correspondence',
    'letter': 'correspondence',
    'memo': 'correspondence',
}


def _infer_document_category(target_doc_type: str) -> str:
    """Map a free-text doc type string to a canonical document_category value.

    Returns empty string when no mapping is found (caller falls back to
    filtering on doc_type directly).
    """
    target_lower = target_doc_type.lower()
    for keyword, category in _DOC_TYPE_TO_CATEGORY.items():
        if keyword in target_lower:
            return category
    return ''


def _results_need_broadening(
    candidates: list[ChunkCandidate],
    target_doc_type: str | None = None,
) -> tuple[bool, str]:
    """Check if search results need broadening.

    Returns a tuple of (should_broaden, reason) where reason is one of:
    - 'type_mismatch': query asks for type X but results have none of type X
    - 'document_concentration': >60% of results from a single document
    - 'diversity_gap': results dominated by returns, few workpapers
    - '': no broadening needed
    """
    if not candidates:
        return False, ''

    # Type mismatch: query asks for a specific doc_type but none of the
    # results match it — this is a retrieval failure, not a diversity issue.
    # Check both doc_type (raw LLM string) and document_category (canonical value).
    # Also canonicalize the target via _infer_document_category so that free-text
    # values like "schedule" correctly match canonical "tax_workpaper".
    if target_doc_type:
        target_lower = target_doc_type.lower()
        target_canonical = _infer_document_category(target_doc_type)
        has_target_type = any(
            target_lower in (c.doc_type or '').lower()
            or target_lower in (c.document_category or '').lower()
            or (target_canonical and target_canonical == (c.document_category or ''))
            for c in candidates
        )
        if not has_target_type:
            return True, 'type_mismatch'

    # Document concentration: too many results from a single document
    doc_counts: dict[str, int] = {}
    for c in candidates:
        doc_counts[c.document_id] = doc_counts.get(c.document_id, 0) + 1
    if doc_counts:
        max_ratio = max(doc_counts.values()) / len(candidates)
        if max_ratio > settings.MAX_SINGLE_DOC_RATIO:
            return True, 'document_concentration'

    # Diversity gap: mostly returns, few workpapers (existing logic)
    type_counts = {'return': 0, 'workpaper': 0}
    for c in candidates:
        type_counts[_classify_result_type(c.doc_type)] += 1

    if type_counts['workpaper'] >= MIN_WORKPAPER_COUNT:
        return False, ''  # Already have workpapers

    return_ratio = type_counts['return'] / len(candidates)
    if return_ratio >= MIN_RETURN_RATIO:
        return True, 'diversity_gap'

    return False, ''


async def _broaden_search(
    query_embedding: list[float],
    search_params: SearchParameters,
    organization_id: str,
    query_text: str,
    existing_doc_ids: set[str],
    top_k: int = 15,
    broadening_reason: str = 'diversity_gap',
    target_doc_type: str | None = None,
    tenant_collection: Any | None = None,
) -> list[ChunkCandidate]:
    """Execute a broadened second-pass search excluding already-found documents.

    Strategy depends on broadening_reason:
    - 'type_mismatch': Filter on document_category (canonical) or doc_type, relax entity constraints.
    - 'document_concentration': Keep all filters, exclude the concentrated document.
    - 'diversity_gap': Remove doc_type filter, keep entity filters.
    """
    if broadening_reason == 'type_mismatch' and target_doc_type:
        # Keep target type + required filters, drop entity fields unconditionally.
        # Prefer document_category (canonical, always populated) over doc_type
        # (raw LLM string, may be empty after validation).
        doc_category = _infer_document_category(target_doc_type)
        if doc_category:
            broadened_filters: dict[str, Any] = {'document_category': doc_category}
        else:
            broadened_filters = {'doc_type': target_doc_type}
        confidence = search_params.filter_confidence or {}
        for key, val in search_params.filters.items():
            if key in (
                'entity_id',
                'entity_name',
                'filer_code',
                'doc_type',
                'document_category',
            ):
                continue
            if confidence.get(key) == 'required':
                broadened_filters[key] = val

        broadened_params = SearchParameters(
            alpha=settings.FORM_QUERY_ALPHA,
            filters=broadened_filters,
            has_specific_identifiers=bool(broadened_filters),
            entity_resolved=False,
        )
    elif broadening_reason == 'document_concentration':
        # Drop document_id pinning AND entity text filters (name/filer_code).
        # Keep entity_id only when resolved (precise UUID from Core API);
        # drop it when unresolved since it may have come from text matching.
        _drop_keys = {'document_id'} | _ENTITY_TEXT_FILTER_KEYS
        if not search_params.entity_resolved:
            _drop_keys.add('entity_id')
        broadened_filters = {
            k: v for k, v in search_params.filters.items() if k not in _drop_keys
        }
        # Re-admit umbrella (multi-state/various) docs when jurisdiction is
        # in the filter set. With concentration broadening, the original
        # jurisdiction filter excludes multi-state table chunks whose
        # jurisdictions array is empty. Including umbrella docs lets the
        # reranker surface relevant chunks from multi-state workpapers.
        if 'jurisdiction' in broadened_filters:
            broadened_filters['_include_umbrella_jurisdiction'] = True
        broadened_params = SearchParameters(
            alpha=search_params.alpha,
            filters=broadened_filters,
            has_specific_identifiers=bool(broadened_filters),
            entity_resolved=search_params.entity_resolved
            and 'entity_id' in broadened_filters,
        )
        logger.info(
            'document_concentration_broadening_relaxed_entity',
            original_filters=list(search_params.filters.keys()),
            broadened_filters=list(broadened_filters.keys()),
            entity_resolved=search_params.entity_resolved,
            include_umbrella_jurisdiction='jurisdiction' in broadened_filters,
        )
    else:
        # Diversity gap: drop doc_type, keep scope filters.
        # When entity was NOT resolved, also drop entity text filters
        # (name/filer_code) since text matching may be too restrictive.
        broadened_filters = {}
        for key in ('tax_year', 'jurisdiction', 'binder_code'):
            if key in search_params.filters:
                broadened_filters[key] = search_params.filters[key]

        if search_params.entity_resolved:
            # Resolved: keep all entity keys (precise UUID + text for scoring)
            for key in ('entity_id', 'entity_name', 'filer_code'):
                if key in search_params.filters:
                    broadened_filters[key] = search_params.filters[key]
        elif 'entity_id' in search_params.filters:
            # Unresolved but entity_id present: keep ID, drop text filters
            broadened_filters['entity_id'] = search_params.filters['entity_id']

        broadened_params = SearchParameters(
            alpha=settings.DEFAULT_HYBRID_ALPHA,
            filters=broadened_filters,
            has_specific_identifiers=bool(broadened_filters),
            entity_resolved=search_params.entity_resolved
            and 'entity_id' in broadened_filters,
        )
        logger.info(
            'diversity_gap_broadening',
            original_filters=list(search_params.filters.keys()),
            broadened_filters=list(broadened_filters.keys()),
            entity_resolved=search_params.entity_resolved,
        )

    candidates = await _hybrid_search(
        query_embedding=query_embedding,
        search_params=broadened_params,
        organization_id=organization_id,
        query_text=query_text,
        top_k=top_k,
        tenant_collection=tenant_collection,
    )

    # Exclude already-found documents
    new_candidates = [c for c in candidates if c.document_id not in existing_doc_ids]
    excluded_candidates = [c for c in candidates if c.document_id in existing_doc_ids]

    # Prefer workpapers in broadened results
    new_candidates.sort(
        key=lambda c: (
            0 if _classify_result_type(c.doc_type) == 'workpaper' else 1,
            -c.score,
        )
    )

    broadened_details: list[dict[str, Any]] = []
    broadened_category_counts: dict[str, int] = {}
    for c in new_candidates[:top_k]:
        cat = c.document_category or c.doc_type or 'unknown'
        broadened_category_counts[cat] = broadened_category_counts.get(cat, 0) + 1
        broadened_details.append(
            {
                'doc_id': c.document_id,
                'category': c.document_category,
                'doc_type': c.doc_type,
                'score': round(c.score, 4),
            }
        )

    logger.info(
        'broadened_search_results',
        broadening_reason=broadening_reason,
        target_doc_type=target_doc_type,
        raw_candidates=len(candidates),
        excluded_by_dedup=len(excluded_candidates),
        new_candidates=len(new_candidates[:top_k]),
        existing_doc_ids=list(existing_doc_ids),
        category_breakdown=broadened_category_counts,
        candidates=broadened_details,
    )

    return new_candidates[:top_k]


async def _expand_concentrated_document(
    query_embedding: list[float],
    query_text: str,
    document_id: str,
    existing_chunk_ids: set[str],
    organization_id: str,
    alpha: float,
    top_k: int | None = None,
    tenant_collection: Any | None = None,
) -> list[ChunkCandidate]:
    """Fetch additional chunks from a concentrated document with relaxed filters.

    When document_concentration broadening fires, the initial search found only
    a handful of chunks from one document due to restrictive jurisdiction or
    category filters.  This helper re-queries that same document with only a
    ``document_id`` filter so the hybrid scorer can surface all relevant chunks.
    Already-retrieved chunks are excluded so callers can simply append the
    result to the existing candidate list.

    Args:
        query_embedding: Pre-computed query embedding vector.
        query_text: Original user query (for BM25 scoring).
        document_id: The dominant document to expand within.
        existing_chunk_ids: Chunk IDs already in the candidate set (excluded).
        organization_id: Weaviate tenant / org scope.
        alpha: Hybrid search alpha to preserve the original weighting.
        top_k: Max candidates to retrieve (defaults to config setting).

    Returns:
        New ``ChunkCandidate`` objects not already in *existing_chunk_ids*.
    """
    if top_k is None:
        top_k = settings.SAME_DOC_EXPANSION_TOP_K

    relaxed_params = SearchParameters(
        alpha=alpha,
        filters={'document_id': document_id},
        has_specific_identifiers=True,
    )

    candidates = await _hybrid_search(
        query_embedding=query_embedding,
        search_params=relaxed_params,
        organization_id=organization_id,
        query_text=query_text,
        top_k=top_k,
        tenant_collection=tenant_collection,
    )

    new_candidates = [c for c in candidates if c.chunk_id not in existing_chunk_ids]

    logger.info(
        'same_doc_expansion_search',
        document_id=document_id,
        raw_candidates=len(candidates),
        after_dedup=len(new_candidates),
        existing_excluded=len(candidates) - len(new_candidates),
    )

    return new_candidates


def _group_candidates_by_parent(
    candidates: list[ChunkCandidate],
) -> tuple[dict[str, list[ChunkCandidate]], list[ChunkCandidate]]:
    """
    Group candidates by their parent_id.

    Candidates without a parent_id are collected as orphans so they can
    be used as fallback context instead of being silently dropped.

    Args:
        candidates: List of candidate chunks

    Returns:
        Tuple of (candidate_map, orphan_candidates) where candidate_map
        maps parent_id to list of child candidates, and orphan_candidates
        contains chunks without a parent_id.
    """
    candidate_map: dict[str, list[ChunkCandidate]] = {}
    orphans: list[ChunkCandidate] = []

    for candidate in candidates:
        if not candidate.parent_id:
            orphans.append(candidate)
            continue

        if candidate.parent_id not in candidate_map:
            candidate_map[candidate.parent_id] = []
        candidate_map[candidate.parent_id].append(candidate)

    if orphans:
        logger.info(
            'orphan_candidates_detected',
            num_orphans=len(orphans),
            chunk_ids=[c.chunk_id for c in orphans],
        )

    return candidate_map, orphans


def _fetch_sibling_chunks(tenant_collection, parent_id: str) -> list[ChunkCandidate]:
    """
    Fetch all sibling chunks for a given parent_id.

    Args:
        tenant_collection: Weaviate tenant collection
        parent_id: Parent chunk ID

    Returns:
        List of sibling ChunkCandidate objects
    """
    sibling_filter = weaviate.classes.query.Filter.by_property(
        _ws.PROP_PARENT_ID
    ).equal(parent_id)

    sibling_response = tenant_collection.query.fetch_objects(
        filters=sibling_filter,
        limit=100,
    )

    return [_convert_to_chunk_candidate(obj) for obj in sibling_response.objects]


def _fetch_parent_chunk(
    tenant_collection, parent_id: str
) -> tuple[str, str | None] | None:
    """
    Fetch parent chunk content and section header.

    Uses deterministic UUID lookup (fast, exact) with a property-filter
    fallback for chunks inserted before UUID-based storage.

    Args:
        tenant_collection: Weaviate tenant collection
        parent_id: Parent chunk ID

    Returns:
        Tuple of (parent_content, section_header) or None if not found
    """
    weaviate_uuid = chunk_id_to_weaviate_uuid(parent_id)
    logger.info(
        'fetching_parent_chunk',
        parent_id=parent_id,
        weaviate_uuid=weaviate_uuid,
    )

    parent_obj = None
    uuid_lookup_error: str | None = None

    # Primary: deterministic UUID lookup (exact, not affected by tokenization)
    try:
        parent_obj = tenant_collection.query.fetch_object_by_id(
            weaviate_uuid,
        )
        if parent_obj is None:
            logger.warning(
                'parent_chunk_uuid_returned_none',
                parent_id=parent_id,
                weaviate_uuid=weaviate_uuid,
            )
    except Exception as uuid_err:
        uuid_lookup_error = str(uuid_err)
        logger.warning(
            'parent_chunk_uuid_lookup_failed',
            parent_id=parent_id,
            weaviate_uuid=weaviate_uuid,
            error=uuid_lookup_error,
            error_type=type(uuid_err).__name__,
        )

    # Fallback: property filter (for backward compatibility)
    if parent_obj is None:
        try:
            parent_filter = weaviate.classes.query.Filter.by_property(
                _ws.PROP_CHUNK_ID
            ).equal(parent_id)

            parent_response = tenant_collection.query.fetch_objects(
                filters=parent_filter,
                limit=1,
            )

            if parent_response.objects:
                parent_obj = parent_response.objects[0]
                logger.info(
                    'parent_chunk_found_via_filter_fallback',
                    parent_id=parent_id,
                )
            else:
                logger.warning(
                    'parent_chunk_filter_fallback_empty',
                    parent_id=parent_id,
                    uuid_error=uuid_lookup_error,
                )
        except Exception as filter_err:
            logger.warning(
                'parent_chunk_filter_fallback_failed',
                parent_id=parent_id,
                error=str(filter_err),
                error_type=type(filter_err).__name__,
            )

    # Last resort: unfiltered scan (Weaviate Cloud Flex shard index issue)
    if parent_obj is None:
        try:
            scan_response = tenant_collection.query.fetch_objects(
                limit=1000,
                include_vector=False,
            )
            for candidate in scan_response.objects:
                if candidate.properties.get(_ws.PROP_CHUNK_ID) == parent_id:
                    parent_obj = candidate
                    logger.info(
                        'parent_chunk_found_via_scan_fallback',
                        parent_id=parent_id,
                        organization_id=getattr(tenant_collection, '_tenant', ''),
                    )
                    break
        except Exception:
            pass

    if parent_obj is None:
        logger.warning(
            'parent_chunk_lookup_miss',
            parent_id=parent_id,
            weaviate_uuid=weaviate_uuid,
            uuid_error=uuid_lookup_error,
        )
        return None

    parent_props = _ws.unpack_chunk_properties(parent_obj)
    parent_content = parent_props[_ws.PROP_CONTENT]
    section_header = parent_props[_ws.PROP_SECTION_HEADER] or None

    logger.info(
        'parent_chunk_fetched',
        parent_id=parent_id,
        returned_chunk_id=parent_props[_ws.PROP_CHUNK_ID],
        chunk_level=parent_props[_ws.PROP_CHUNK_LEVEL],
        doc_type=parent_props[_ws.PROP_DOC_TYPE],
        content_length=len(parent_content),
    )

    return parent_content, section_header


async def _expand_to_parent_context(
    candidates: list[ChunkCandidate],
    organization_id: str,
    tenant_collection: Any | None = None,
) -> list[ParentContext]:
    """
    Step 6: Expand to parent context (small-to-big retrieval).

    For each selected chunk, fetches its parent and sibling chunks.
    Deduplicates parents (multiple chunks may share same parent).

    Args:
        candidates: List of re-ranked candidate chunks
        organization_id: Organization ID (used as tenant)
        tenant_collection: Pre-connected tenant collection from caller.
            When provided, skips client creation (caller manages lifecycle).

    Returns:
        List of ParentContext objects with expanded context

    Raises:
        ValueError: If Weaviate URL is not configured
    """
    logger.info('expanding_to_parent_context', num_candidates=len(candidates))

    owns_client = tenant_collection is None
    client = None
    parent_contexts: dict[str, ParentContext] = {}

    try:
        if owns_client:
            client = create_weaviate_client()
            collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
            ensure_tenant_ready(collection, organization_id)
            tenant_collection = collection.with_tenant(organization_id)

        # Group candidates by parent_id (orphans collected separately)
        candidate_map, orphan_candidates = _group_candidates_by_parent(candidates)

        for parent_id, child_candidates in candidate_map.items():
            if parent_id in parent_contexts:
                # Already fetched this parent
                continue

            try:
                # Fetch parent chunk (Level 1)
                parent_result = _fetch_parent_chunk(tenant_collection, parent_id)

                # Fetch all sibling chunks (same parent_id) — needed for both
                # normal expansion and the missing-parent fallback below.
                sibling_candidates = _fetch_sibling_chunks(tenant_collection, parent_id)

                if not parent_result:
                    # Parent L1 chunk not found — synthesize parent context
                    # from sibling chunks so children still get grouped with
                    # full sibling context instead of being orphaned.
                    section_header = (
                        child_candidates[0].section_header if child_candidates else None
                    )

                    # Merge original candidates into sibling list
                    sibling_ids = {c.chunk_id for c in sibling_candidates}
                    for candidate in child_candidates:
                        if candidate.chunk_id and candidate.chunk_id not in sibling_ids:
                            sibling_candidates.append(candidate)
                            sibling_ids.add(candidate.chunk_id)

                    if sibling_candidates:
                        # Build synthetic parent content from siblings
                        sorted_siblings = sorted(
                            sibling_candidates,
                            key=lambda c: c.page_number or 0,
                        )
                        parent_content = '\n\n'.join(
                            c.content for c in sorted_siblings if c.content
                        )

                        first = child_candidates[0]
                        best_score = max(c.score for c in child_candidates)
                        parent_contexts[parent_id] = ParentContext(
                            parent_id=parent_id,
                            parent_content=parent_content,
                            section_header=section_header,
                            child_chunks=sibling_candidates,
                            doc_type=first.doc_type,
                            tax_year=first.tax_year,
                            entity_name=first.entity_name,
                            original_filename=first.original_filename,
                            filer_code=first.filer_code,
                            binder_code=first.binder_code,
                            max_score=best_score,
                        )
                        logger.info(
                            'parent_context_synthesized_from_siblings',
                            parent_id=parent_id,
                            num_siblings=len(sibling_candidates),
                            num_children=len(child_candidates),
                            synthetic_content_length=len(parent_content),
                        )
                        continue

                    # No siblings found either — fall back to orphan handling
                    logger.warning(
                        'parent_chunk_not_found_no_siblings',
                        parent_id=parent_id,
                        num_children=len(child_candidates),
                    )
                    orphan_candidates.extend(child_candidates)
                    continue

                parent_content, section_header = parent_result

                # Merge original reranked candidates into sibling list.
                # Weaviate cloud eventual consistency can cause the sibling
                # fetch to miss recently-embedded chunks, which downstream
                # consumers would otherwise drop (no chunk_id match → no
                # hits → 0 context).
                sibling_ids = {c.chunk_id for c in sibling_candidates}
                for candidate in child_candidates:
                    if candidate.chunk_id and candidate.chunk_id not in sibling_ids:
                        sibling_candidates.append(candidate)
                        sibling_ids.add(candidate.chunk_id)

                # Create parent context
                if child_candidates:
                    first = child_candidates[0]
                    best_score = max(c.score for c in child_candidates)
                    parent_contexts[parent_id] = ParentContext(
                        parent_id=parent_id,
                        parent_content=parent_content,
                        section_header=section_header,
                        child_chunks=sibling_candidates,
                        doc_type=first.doc_type,
                        tax_year=first.tax_year,
                        entity_name=first.entity_name,
                        original_filename=first.original_filename,
                        filer_code=first.filer_code,
                        binder_code=first.binder_code,
                        max_score=best_score,
                    )

            except Exception as e:
                logger.warning(
                    'parent_expansion_error',
                    parent_id=parent_id,
                    error=str(e),
                )
                orphan_candidates.extend(child_candidates)
                continue

        # Fallback: create synthetic parent contexts for orphan chunks
        # (no parent_id, or parent not found in Weaviate).
        for orphan in orphan_candidates:
            synthetic_id = f'orphan_{orphan.chunk_id}'
            if synthetic_id in parent_contexts:
                continue
            parent_contexts[synthetic_id] = ParentContext(
                parent_id=synthetic_id,
                parent_content='',
                section_header=orphan.section_header,
                child_chunks=[orphan],
                doc_type=orphan.doc_type,
                tax_year=orphan.tax_year,
                entity_name=orphan.entity_name,
                original_filename=orphan.original_filename,
                filer_code=orphan.filer_code,
                binder_code=orphan.binder_code,
                max_score=orphan.score,
            )

    finally:
        if owns_client and client is not None:
            client.close()

    logger.info(
        'parent_context_expansion_complete',
        num_parent_contexts=len(parent_contexts),
        num_orphans=len(orphan_candidates),
    )

    return list(parent_contexts.values())


def _build_filter_relaxation_levels(
    filters: dict[str, Any],
    filter_confidence: dict[str, str] | None = None,
    original_alpha: float = 0.7,
    entity_resolved: bool = False,
) -> list[tuple[dict[str, Any], float]]:
    """Build progressively relaxed (filter, alpha) pairs for fallback search.

    Each level relaxes filters and/or alpha to cast a wider net:
    Level 0: all filters, original alpha
    Level 1: required-only filters, original alpha (if different from L0)
    Level 1.5: drop entity constraints, keep scope filters, original alpha
    Level 2: no filters, mid alpha (intermediate step)
    Level 3: no filters, pure BM25 (if keyword fallback enabled)
    """
    if not filters:
        return [({}, original_alpha)]

    confidence = filter_confidence or {}
    optional_keys = [k for k in filters if confidence.get(k) == 'optional']
    required_keys = [k for k in filters if k not in optional_keys]

    levels: list[tuple[dict[str, Any], float]] = [
        (dict(filters), original_alpha),
    ]

    # L1: Drop optional filters
    if optional_keys:
        remaining = {k: v for k, v in filters.items() if k in required_keys}
        if remaining and remaining != filters:
            levels.append((remaining, original_alpha))

    # L1.5: Drop entity constraints, keep scope filters.
    # When entity_resolved, keep entity_id (precise); otherwise drop all entity keys.
    # Also re-admit umbrella (multi-state/various) docs when jurisdiction is in scope —
    # with entity constraints gone, the reranker can surface the relevant chunks from
    # those documents without the candidate pool being narrowed too aggressively.
    entity_keys_in_filters = _ENTITY_FILTER_KEYS & set(filters)
    if entity_keys_in_filters:
        drop_keys = (
            _ENTITY_TEXT_FILTER_KEYS
            if entity_resolved and 'entity_id' in filters
            else _ENTITY_FILTER_KEYS
        )
        scope_only = {k: v for k, v in filters.items() if k not in drop_keys}
        if 'jurisdiction' in scope_only:
            scope_only['_include_umbrella_jurisdiction'] = True
        last_filters = levels[-1][0]
        if scope_only and scope_only != last_filters:
            levels.append((scope_only, original_alpha))

    # L2: No filters, mid alpha (intermediate step before pure BM25)
    levels.append(({}, settings.RELAXATION_MID_ALPHA))

    # L3: No filters, pure BM25 (last resort)
    if settings.ENABLE_KEYWORD_FALLBACK:
        levels.append(({}, settings.RELAXATION_FALLBACK_ALPHA))

    return levels


async def retrieve_chunks(
    query: str,
    organization_id: str,
    top_k: int | None = None,
) -> dict[str, Any]:
    """Pure RAG retrieval: analyze query, hybrid search, rerank, return chunks.

    No LLM generation, no streaming, no conversation history. Returns the
    reranked chunk candidates as plain dicts so the API layer can serialize
    them directly.

    Flow:
      1. Analyze query (LLM with regex fallback) → filters, alpha, doc_type_category.
      2. Generate query embedding + resolve entity aliases in parallel.
      3. Hybrid search (multi-query for composition mode, single otherwise).
      4. Filter relaxation cascade if no candidates.
      5. Re-rank with cross-encoder.
      6. Optional broadening + same-document expansion.

    Args:
        query: User query text.
        organization_id: Organization ID (used as Weaviate tenant).
        top_k: Optional override for the final chunk count after reranking.

    Returns:
        Dict with `query`, `chunks` (list of dicts), and `metadata`
        (search params, relaxation level, broadening info, etc.).
    """
    if not query or not query.strip():
        return {
            'query': query,
            'chunks': [],
            'metadata': {'error': 'empty query'},
        }
    if not organization_id:
        return {
            'query': query,
            'chunks': [],
            'metadata': {'error': 'missing organization_id'},
        }

    logger.info(
        'retrieving_chunks_for_query',
        query=query,
        organization_id=organization_id,
        top_k=top_k,
    )

    # Step 1: Analyze query — filters, alpha, doc_type_category, etc.
    intent = await _dispatch_query(query)
    effective_query = intent.reformulated_query or query
    requested_top_k = top_k or intent.suggested_top_k

    # Step 2: Generate query embedding + resolve entity aliases (parallel).
    query_embedding, resolved_entity_id = await asyncio.gather(
        _get_query_embedding(effective_query),
        _resolve_query_entity(
            entity_name=intent.filters.get('entity_name'),
            filer_code=intent.filters.get('filer_code'),
            organization_id=organization_id,
        ),
    )

    entity_was_resolved = bool(resolved_entity_id)
    if resolved_entity_id:
        intent.filters['entity_id'] = resolved_entity_id
        intent.filters.pop('entity_name', None)
        intent.filters.pop('filer_code', None)
        intent.filter_confidence.pop('entity_name', None)
        intent.filter_confidence.pop('filer_code', None)
        intent.filter_confidence['entity_id'] = 'required'

    search_params = intent.to_search_params()
    search_params.entity_resolved = entity_was_resolved

    candidates: list[ChunkCandidate] = []
    reranked: list[ChunkCandidate] = []
    relaxation_level_used = 0
    broadening_reason: str | None = None
    should_execute_broadening = False

    wv_client = create_weaviate_client()
    try:
        wv_collection = wv_client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
        ensure_tenant_ready(wv_collection, organization_id)
        tenant_collection = wv_collection.with_tenant(organization_id)

        # Step 3: Hybrid search.
        if intent.chat_mode == 'composition' and intent.sub_queries:
            sub_query_top_k = max(requested_top_k, settings.HYBRID_SEARCH_TOP_K * 2)
            candidates = await _multi_query_hybrid_search(
                sub_queries=intent.sub_queries,
                search_params=search_params,
                organization_id=organization_id,
                top_k_per_query=sub_query_top_k,
                tenant_collection=tenant_collection,
            )
        else:
            candidates = await _hybrid_search(
                query_embedding=query_embedding,
                search_params=search_params,
                organization_id=organization_id,
                query_text=effective_query,
                top_k=requested_top_k,
                tenant_collection=tenant_collection,
            )

        # Step 4: Progressive filter + alpha relaxation cascade.
        if not candidates and search_params.filters:
            relaxation_levels = _build_filter_relaxation_levels(
                search_params.filters,
                filter_confidence=search_params.filter_confidence,
                original_alpha=search_params.alpha,
                entity_resolved=entity_was_resolved,
            )
            for relax_idx, (relaxed_filters, relaxed_alpha) in enumerate(
                relaxation_levels[1:], start=1
            ):
                logger.info(
                    'retrying_search_with_relaxed_filters',
                    original_filters=search_params.filters,
                    relaxed_filters=relaxed_filters,
                    alpha=relaxed_alpha,
                    level=relax_idx,
                )
                relaxed_params = SearchParameters(
                    alpha=relaxed_alpha,
                    filters=relaxed_filters,
                    has_specific_identifiers=bool(relaxed_filters),
                    entity_resolved=entity_was_resolved
                    and 'entity_id' in relaxed_filters,
                )
                candidates = await _hybrid_search(
                    query_embedding=query_embedding,
                    search_params=relaxed_params,
                    organization_id=organization_id,
                    query_text=effective_query,
                    top_k=settings.HYBRID_SEARCH_TOP_K,
                    tenant_collection=tenant_collection,
                )
                if candidates:
                    relaxation_level_used = relax_idx
                    break

        if candidates:
            # Step 5: Re-rank with cross-encoder.
            reranked = await _rerank_candidates(
                query=effective_query,
                candidates=candidates,
                top_k=requested_top_k,
            )

            # Step 6: Automatic query broadening.
            target_doc_type = intent.filters.get('doc_type') or intent.doc_type_category
            _, broadening_reason = _results_need_broadening(
                reranked, target_doc_type=target_doc_type
            )
            should_execute_broadening = broadening_reason in (
                'type_mismatch',
                'document_concentration',
            ) or (intent.broaden_search and broadening_reason == 'diversity_gap')

            if should_execute_broadening:
                existing_doc_ids = {c.document_id for c in reranked}
                broadened_candidates = await _broaden_search(
                    query_embedding=query_embedding,
                    search_params=search_params,
                    organization_id=organization_id,
                    query_text=effective_query,
                    existing_doc_ids=existing_doc_ids,
                    broadening_reason=broadening_reason,
                    target_doc_type=target_doc_type,
                    tenant_collection=tenant_collection,
                )
                if broadened_candidates:
                    broadened_reranked = await _rerank_candidates(
                        query=effective_query,
                        candidates=broadened_candidates,
                        top_k=10,
                    )
                    reranked = reranked + broadened_reranked

            # Same-document expansion when concentration is the trigger.
            if (
                settings.ENABLE_SAME_DOC_EXPANSION
                and should_execute_broadening
                and broadening_reason == 'document_concentration'
            ):
                expansion_doc_counts: dict[str, int] = {}
                for c in reranked:
                    expansion_doc_counts[c.document_id] = (
                        expansion_doc_counts.get(c.document_id, 0) + 1
                    )
                dominant_doc_id = max(
                    expansion_doc_counts,
                    key=lambda d: expansion_doc_counts[d],
                )
                existing_chunk_ids = {c.chunk_id for c in reranked}
                expansion_candidates = await _expand_concentrated_document(
                    query_embedding=query_embedding,
                    query_text=effective_query,
                    document_id=dominant_doc_id,
                    existing_chunk_ids=existing_chunk_ids,
                    organization_id=organization_id,
                    alpha=search_params.alpha,
                    tenant_collection=tenant_collection,
                )
                if expansion_candidates:
                    expansion_reranked = await _rerank_candidates(
                        query=effective_query,
                        candidates=expansion_candidates,
                        top_k=15,
                    )
                    reranked = reranked + expansion_reranked
    finally:
        wv_client.close()

    chunks_payload = [
        {
            'chunk_id': c.chunk_id,
            'document_id': c.document_id,
            'content': c.content,
            'score': c.score,
            'parent_id': c.parent_id,
            'section_header': c.section_header,
            'page_number': c.page_number,
            'doc_type': c.doc_type,
            'tax_year': c.tax_year,
            'entity_name': c.entity_name,
            'jurisdiction': c.jurisdiction,
            'original_filename': c.original_filename,
            'is_table': c.is_table,
            'filer_code': c.filer_code,
            'binder_code': c.binder_code,
            'document_number': c.document_number,
            'document_category': c.document_category,
        }
        for c in reranked
    ]

    metadata = {
        'num_candidates': len(candidates),
        'num_reranked': len(reranked),
        'query_type': intent.query_type,
        'alpha': search_params.alpha,
        'filters': search_params.filters,
        'reformulated_query': intent.reformulated_query,
        'chat_mode': intent.chat_mode,
        'doc_type_category': intent.doc_type_category,
        'relaxation_level_used': relaxation_level_used,
        'broadening_triggered': should_execute_broadening,
        'broadening_reason': broadening_reason if should_execute_broadening else None,
        'entity_resolved': entity_was_resolved,
    }

    logger.info(
        'chunks_retrieved_for_query',
        query=query,
        organization_id=organization_id,
        num_candidates=len(candidates),
        num_returned=len(chunks_payload),
        query_type=intent.query_type,
        alpha=search_params.alpha,
        relaxation_level_used=relaxation_level_used,
        broadening_triggered=should_execute_broadening,
        broadening_reason=metadata['broadening_reason'],
        entity_resolved=entity_was_resolved,
    )

    return {
        'query': query,
        'chunks': chunks_payload,
        'metadata': metadata,
    }
