"""Entity resolution via Core API alias system.

For each entity reference extracted from a document, resolves to an existing
entityId (alias group) or creates a new one. Uses exact match, fuzzy match
with Haiku confirmation, and auto-creation as a three-tier fallback.

This module is framework-agnostic -- no Celery imports.
"""

import json

import structlog

from app.core.config import settings
from app.services.business_logic.haiku_helpers import call_haiku, parse_json_response
from app.services.business_logic.metadata_extractor import (
    DocumentMetadata,
    EntityReference,
)
from app.services.business_logic.string_similarity import pre_score_candidate
from app.services.core_api_client import CoreAPIClient, get_core_api_client

logger = structlog.get_logger()

_FUZZY_MATCH_MIN_CONFIDENCE = 0.7

# Per-type confidence thresholds for fuzzy matching
_FUZZY_THRESHOLDS: dict[str, float] = {
    'full_name': 0.7,
    'abbreviation': 0.85,
    'filer_code': 0.85,
    'ein': 1.0,  # effectively disabled — EINs skip fuzzy entirely
}

# Algorithmic pre-scoring thresholds for fuzzy candidate filtering.
# Above auto-accept: skip Haiku, accept directly.
# Below auto-reject: skip Haiku, reject candidate.
# Between: send to Haiku for confirmation (existing behavior).
_ALGO_AUTO_ACCEPT_THRESHOLD = 0.85
_ALGO_AUTO_REJECT_THRESHOLD = 0.4

ENTITY_MATCH_PROMPT = """\
You are an entity resolution assistant for tax documents. Determine if these \
two entity references refer to the same real-world entity.

Reference from document: "{document_alias}" (category: {entity_category}, type: {alias_type})
Candidate from database: "{candidate_alias}" (type: {candidate_type})

Consider:
- Abbreviations vs full names (e.g., "SLS" = "Stone Lake Stoners LLC")
- EINs matching company names
- Minor spelling variations or OCR errors
- Parent/subsidiary relationships should be treated as DIFFERENT entities

Return ONLY a JSON object:
{{"match": true or false, "confidence": 0.0-1.0, "reasoning": "brief explanation"}}"""


async def _create_alias(
    client: CoreAPIClient,
    alias: str,
    alias_type: str,
    organization_id: str,
    document_id: str,
    entity_id: str | None = None,
    confidence: float = 0.9,
) -> str | None:
    """Create an entity alias via Core API POST.

    Returns the entityId (existing or newly generated), or None on failure.
    """
    payload: dict = {
        'alias': alias,
        'aliasType': alias_type,
        'organizationId': organization_id,
        'documentId': document_id,
        'confidence': confidence,
    }
    if entity_id:
        payload['entityId'] = entity_id

    response = await client.post(
        endpoint='/api/v1/entity-aliases/',
        data=payload,
    )
    data = response.get('data', {})
    return data.get('entityId')


async def _try_fuzzy_match(
    client: CoreAPIClient,
    alias: str,
    alias_type: str,
    organization_id: str,
    document_id: str,
    min_confidence: float = _FUZZY_MATCH_MIN_CONFIDENCE,
    entity_category: str = 'COMPANY',
) -> str | None:
    """Try fuzzy match against existing aliases with algorithmic pre-screening.

    Three-tier candidate evaluation:
    1. Algorithmic score >= 0.85: auto-accept (skip Haiku)
    2. Algorithmic score < 0.4: auto-reject (skip Haiku)
    3. Score 0.4-0.85: Haiku confirmation (existing behavior)

    Returns matched entityId or None.
    """
    response = await client.get(
        endpoint='/api/v1/entity-aliases/match',
        params={
            'alias': alias,
            'organizationId': organization_id,
            'aliasType': alias_type,
        },
    )
    candidates = response.get('data') or []
    if not isinstance(candidates, list) or not candidates:
        return None

    for candidate in candidates[:3]:
        candidate_alias = candidate.get('alias', '')
        candidate_type = candidate.get('aliasType', '')
        candidate_entity_id = candidate.get('entityId', '')

        if not candidate_entity_id:
            continue

        # --- Algorithmic pre-scoring ---
        algo_score = pre_score_candidate(alias, candidate_alias, alias_type)

        logger.info(
            'entity_fuzzy_pre_score',
            document_alias=alias,
            candidate_alias=candidate_alias,
            alias_type=alias_type,
            algo_score=round(algo_score, 3),
        )

        # Auto-reject: score too low, skip Haiku
        if algo_score < _ALGO_AUTO_REJECT_THRESHOLD:
            logger.info(
                'entity_fuzzy_auto_rejected',
                document_alias=alias,
                candidate_alias=candidate_alias,
                algo_score=round(algo_score, 3),
            )
            continue

        # Auto-accept: score high enough, skip Haiku
        if algo_score >= _ALGO_AUTO_ACCEPT_THRESHOLD:
            await _create_alias(
                client,
                alias=alias,
                alias_type=alias_type,
                organization_id=organization_id,
                document_id=document_id,
                entity_id=candidate_entity_id,
                confidence=algo_score,
            )
            logger.info(
                'entity_fuzzy_auto_accepted',
                alias=alias,
                candidate=candidate_alias,
                entity_id=candidate_entity_id,
                algo_score=round(algo_score, 3),
            )
            return candidate_entity_id

        # --- Middle zone: Haiku confirmation ---
        prompt = ENTITY_MATCH_PROMPT.format(
            document_alias=alias,
            entity_category=entity_category,
            alias_type=alias_type,
            candidate_alias=candidate_alias,
            candidate_type=candidate_type,
        )
        haiku_response = await call_haiku(
            prompt,
            max_tokens=256,
            model=settings.METADATA_EXTRACTION_MODEL,
            operation='entity_alias_match',
            metadata={
                'document_alias': alias,
                'candidate_alias': candidate_alias,
                'alias_type': alias_type,
                'algo_pre_score': round(algo_score, 3),
            },
        )
        if not haiku_response:
            continue

        try:
            result = parse_json_response(haiku_response)
            if not isinstance(result, dict):
                result = {}
        except (json.JSONDecodeError, ValueError):
            logger.warning(
                'entity_match_haiku_parse_failed',
                alias=alias,
                candidate=candidate_alias,
            )
            continue

        if result.get('match') and result.get('confidence', 0) >= min_confidence:
            await _create_alias(
                client,
                alias=alias,
                alias_type=alias_type,
                organization_id=organization_id,
                document_id=document_id,
                entity_id=candidate_entity_id,
                confidence=result.get('confidence', 0.7),
            )
            logger.info(
                'entity_fuzzy_match_confirmed',
                alias=alias,
                candidate=candidate_alias,
                entity_id=candidate_entity_id,
                confidence=result.get('confidence'),
                algo_pre_score=round(algo_score, 3),
            )
            return candidate_entity_id

    return None


# Confidence threshold below which references are still resolved but flagged
_LOW_CONFIDENCE_THRESHOLD = 0.5


async def _resolve_single_reference(
    ref: EntityReference,
    organization_id: str,
    document_id: str,
) -> str | None:
    """Resolve a single entity reference to an entityId via Core API.

    Three-tier resolution:
    1. Exact match lookup
    2. Fuzzy match + Haiku confirmation
    3. Create new alias (auto-generates entityId)

    Low-confidence references (e.g. truncated OCR names) are still resolved
    but their confidence is passed through so the alias is flagged for review.

    Returns resolved entityId string, or None on failure.
    """
    client = get_core_api_client()
    alias = ref.name.strip()
    if not alias:
        return None

    # Use granular reference_type as aliasType for Core API
    alias_type = ref.reference_type  # 'full_name', 'abbreviation', 'filer_code', 'ein'
    alias_confidence = ref.confidence

    if alias_confidence < _LOW_CONFIDENCE_THRESHOLD:
        logger.info(
            'entity_low_confidence_ref',
            alias=alias,
            confidence=alias_confidence,
        )

    # --- Tier 1: Exact match ---
    try:
        response = await client.get(
            endpoint='/api/v1/entity-aliases/fetch',
            params={
                'alias': alias,
                'organizationId': organization_id,
                'aliasType': alias_type,
            },
        )
        data = response.get('data')
        if data and data.get('entityId'):
            logger.info('entity_exact_match', alias=alias, entity_id=data['entityId'])
            return data['entityId']
    except Exception:
        logger.warning('entity_exact_match_failed', alias=alias)

    # --- Tier 2: Fuzzy match + Haiku confirmation (skip for deterministic EINs) ---
    if ref.reference_type != 'ein':
        fuzzy_threshold = _FUZZY_THRESHOLDS.get(
            ref.reference_type,
            _FUZZY_MATCH_MIN_CONFIDENCE,
        )
        try:
            fuzzy_entity_id = await _try_fuzzy_match(
                client,
                alias,
                alias_type,
                organization_id,
                document_id,
                min_confidence=fuzzy_threshold,
                entity_category=ref.alias_type,  # PERSON or COMPANY for Haiku context
            )
            if fuzzy_entity_id:
                return fuzzy_entity_id
        except Exception:
            logger.warning('entity_fuzzy_match_failed', alias=alias)

    # --- Tier 3: Create new alias (no existing match) ---
    try:
        entity_id = await _create_alias(
            client,
            alias=alias,
            alias_type=alias_type,
            organization_id=organization_id,
            document_id=document_id,
            entity_id=None,
            confidence=alias_confidence,
        )
        logger.info(
            'entity_new_alias_created',
            alias=alias,
            entity_id=entity_id,
            confidence=alias_confidence,
        )
    except Exception:
        logger.warning('entity_create_alias_failed', alias=alias)
        return None
    else:
        return entity_id


async def resolve_entity_references(
    metadata: DocumentMetadata,
    organization_id: str,
    document_id: str,
) -> None:
    """Resolve all entity references in metadata against the Core API alias system.

    Modifies metadata.resolved_entity_id in-place with the primary entity's
    resolved ID. The primary entity is selected by priority:
    1. The first full_name reference
    2. The first filer_code reference
    3. The first reference of any type

    Each reference is resolved independently (all aliases get registered),
    but only the primary one determines the document's entity_id.
    """
    if not metadata.entity_references:
        logger.debug('no_entity_references_to_resolve')
        return

    if not settings.CORE_API_BASE_URL:
        logger.warning('core_api_base_url_not_configured_skipping_entity_resolution')
        return

    # Determine primary reference by priority (skip low-confidence refs)
    primary_ref: EntityReference | None = None
    for ref in metadata.entity_references:
        if (
            ref.reference_type == 'full_name'
            and ref.confidence >= _LOW_CONFIDENCE_THRESHOLD
        ):
            primary_ref = ref
            break
    if not primary_ref:
        for ref in metadata.entity_references:
            if (
                ref.reference_type == 'filer_code'
                and ref.confidence >= _LOW_CONFIDENCE_THRESHOLD
            ):
                primary_ref = ref
                break
    if not primary_ref:
        # Fall back to highest-confidence ref of any type
        sorted_refs = sorted(
            metadata.entity_references,
            key=lambda r: r.confidence,
            reverse=True,
        )
        primary_ref = sorted_refs[0]

    # Resolve all references
    resolved_ids: dict[str, str] = {}
    for ref in metadata.entity_references:
        try:
            entity_id = await _resolve_single_reference(
                ref,
                organization_id,
                document_id,
            )
            if entity_id:
                resolved_ids[ref.name] = entity_id
        except Exception:
            logger.warning(
                'entity_reference_resolution_failed',
                ref_name=ref.name,
                ref_type=ref.reference_type,
            )

    # Set the primary resolved entity ID on metadata
    if primary_ref and primary_ref.name in resolved_ids:
        metadata.resolved_entity_id = resolved_ids[primary_ref.name]
        logger.info(
            'primary_entity_resolved',
            entity_name=primary_ref.name,
            entity_id=metadata.resolved_entity_id,
            total_refs=len(metadata.entity_references),
            total_resolved=len(resolved_ids),
        )
    elif resolved_ids:
        metadata.resolved_entity_id = next(iter(resolved_ids.values()))
        logger.info(
            'primary_entity_fallback_resolved',
            entity_id=metadata.resolved_entity_id,
        )
    else:
        logger.info(
            'no_entity_references_resolved',
            total_refs=len(metadata.entity_references),
        )

    # Fix 2.5: Populate referenced_entity_ids with ALL unique resolved entity IDs.
    # This enables retrieval filters to match documents where the queried entity
    # appears as a secondary/referenced entity, not just the primary one.
    # Tax correspondence almost always references multiple entities; this field
    # ensures those multi-entity documents are discoverable.
    unique_ids = sorted(set(resolved_ids.values()))
    metadata.referenced_entity_ids = unique_ids
    if unique_ids:
        logger.info(
            'referenced_entity_ids_populated',
            count=len(unique_ids),
            entity_ids=unique_ids,
        )
