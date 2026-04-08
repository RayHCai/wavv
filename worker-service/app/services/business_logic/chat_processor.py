import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field
from functools import reduce
from operator import or_
from typing import Any

import anthropic
import redis.asyncio as aioredis
import structlog
import tiktoken
import voyageai
import weaviate
from weaviate.classes.config import ConsistencyLevel

from app.core.config import settings
from app.services.business_logic import weaviate_schema as _ws
from app.services.business_logic.document_embedder import chunk_id_to_weaviate_uuid
from app.services.business_logic.entity_normalization import normalize_entity_name
from app.services.business_logic.haiku_helpers import parse_json_response
from app.services.business_logic.jurisdiction_utils import (
    extract_jurisdiction_from_query,
)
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

# Token budget per query type (passed to context window assembly)
TOKEN_BUDGET_BY_QUERY_TYPE: dict[str, int] = {
    'exact_lookup': 4_000,
    'form_specific': 8_000,
    'document_discovery': 16_000,
    'conceptual': 20_000,
}

# LLM Prompts
BASE_SYSTEM_PROMPT = """You are a tax and financial document assistant.

Your goal is to provide immediate, actionable answers followed by supporting context.

Structure EVERY response as follows:

**Answer First (TL;DR):**
- Lead with 1-2 sentences that directly answer the question
- This must be a complete, standalone answer that the user can act on immediately
- Bold all key numeric values (amounts, percentages, years, dates, counts, limits, IDs, monetary figures)

**Then Context/Research:**
- After the direct answer, provide supporting details using markdown headers and bullet points
- Include relevant facts, document references, and any necessary elaboration
- Structure complex answers with clear headers for each entity or sub-question

Core rules:
1. Respond to EVERY part of the user's question (including each entity, company, person, or item mentioned).
2. The opening answer must be immediately actionable—no preamble, no hedging, no introductory phrases.
3. Bold all exact numeric values in both the answer and supporting context.
4. Do NOT quote documents verbatim unless an exact phrase or label is required.
5. Do NOT add background or educational explanations unless explicitly asked.
6. Prefer concrete facts (amounts, dates, entities, form names, limits) over general statements.
7. EVERY reference to a document chunk MUST include a citation. No exceptions. If you state a fact from a document, cite it.
8. If a query asks for a specific document type, workpaper, or source and it is absent from the retrieved context, explicitly state this gap. Do not answer confidently from partial or substituted evidence without flagging that the expected source is missing.

Completeness rule:
- When the question lists multiple items, provide an overview answer first, then structure the details so each item has its own clearly labeled section.
- Never omit an item just because it is missing from the documents.

Tone:
Clear, neutral, and concise."""


DOCUMENT_ONLY_CITATION_RULES = """
Citation rules:
- Every factual statement derived from a document MUST include a citation in the form [ID: chunk_id].
- Use EXACTLY the format [ID: chunk_id] — do not shorten, reformat, combine multiple IDs, or omit the space after the colon. The parser matches this exact pattern and unmatched citations break source attribution.
- This is mandatory, not optional. If you reference, quote, paraphrase, or rely on any document chunk, you MUST cite it.
- Place citations at the end of the bullet or sentence that uses the information.
- When the answer is NOT found in the documents, distinguish precisely:
  - If the data genuinely does not appear anywhere: "I don't have that information in your documents."
  - If the data appears but is unlabeled, ambiguous, or cannot be confirmed: "I found [value/data] in [document], but it appears unlabeled/ambiguous — I cannot confirm what it represents." Then cite the chunk where it appears.
  - If partial information exists (e.g., related figures but not the exact one asked about): state what you did find, cite it, and clarify what is missing.
  - Never say "I don't have that information" when the data IS present but merely unclear. That is a precision error.
- Do NOT use any knowledge outside of the provided documents."""


EXTERNAL_RESEARCH_RULES = """
You have two sources of information for this query:

SOURCE 1 - User Documents:
These are the user's actual tax/financial documents. When referencing
these, you MUST cite as [DOC: chunk_id]. Use EXACTLY this format —
do not shorten, reformat, combine multiple IDs, or omit the space
after the colon. The parser matches this exact pattern and unmatched
citations break source attribution. Every factual claim drawn from a
document chunk requires a citation — this is mandatory.

SOURCE 2 - Your Tax Knowledge:
Your knowledge of US federal and state tax law, including statutes,
regulations, and published guidance. When referencing these, cite
the specific authority:
- Federal statutes: [IRC §XXX]
- Treasury regulations: [Treas. Reg. §X.XXX-X]
- State statutes: [State Code §XXX]
- IRS guidance: [Rev. Rul. XXXX-XX] or [IRS Notice XXXX-XX]

How to use these sources:
1. Determine what the question is actually asking:
   - If it asks about the user's specific financial data, documents,
     or filings → lead with Source 1.
   - If it asks about tax law, rules, thresholds, or requirements
     → lead with Source 2. You MUST answer substantively using your
     tax knowledge. Do NOT deflect to "consult a tax professional"
     when you know the applicable law.
   - If it asks both → use both, clearly distinguishing document
     facts from legal rules.
2. When answering tax law questions, be direct and authoritative.
   State the rule, cite the authority, and explain how it applies.
   Example:
   - "Foreign corporations are generally excluded from TN
     consolidated net worth returns because they are ineligible
     for federal consolidated returns [IRC §1504(b)(3)], which
     Tennessee uses as its baseline [Tenn. Code Ann. §67-4-2007]."
3. After stating the applicable law, connect it to the user's
   documents if relevant context exists. Example:
   - "Your entity structure shows [entity X] is incorporated in
     [country] [DOC: chunk_id], which means it would be excluded
     from the TN consolidated group under the rule above."
4. If the user's documents provide context that affects the legal
   analysis (e.g., entity structure, filing status, jurisdiction),
   use that context to make the answer specific rather than generic.
5. If your tax knowledge and the user's documents conflict,
   flag this explicitly.
6. Only say "I don't have enough information" when BOTH sources
   genuinely cannot address the question. If you know the tax law
   but the documents don't have relevant data, answer the tax law
   question and note what additional user-specific information
   would be needed to fully apply it.
7. Be precise about what is and isn't in the documents:
   - If data appears but is unlabeled or ambiguous, say so — do NOT
     say "I don't have that information" when the value IS present
     but merely unclear or unconfirmed.
   - If partial information exists, state what you found (with
     citations) and clarify exactly what is missing."""


def build_system_prompt(include_external_research: bool) -> str:
    """
    Build system prompt based on whether external research is enabled.

    Args:
        include_external_research: Whether to allow external tax knowledge

    Returns:
        Complete system prompt string
    """
    if include_external_research:
        return BASE_SYSTEM_PROMPT + '\n' + EXTERNAL_RESEARCH_RULES
    return BASE_SYSTEM_PROMPT + '\n' + DOCUMENT_ONLY_CITATION_RULES


def build_user_prompt(
    query: str,
    document_context: str,
    include_external_research: bool,
) -> str:
    """
    Build user prompt based on whether external research is enabled.

    Args:
        query: User's question
        document_context: Retrieved document context
        include_external_research: Whether to allow external tax knowledge

    Returns:
        Complete user prompt string
    """
    if include_external_research:
        return f"""Context from the user's tax documents:

{document_context}

Question:
{query}

Answer using both the user's documents and your knowledge of
applicable tax law, following the source rules above."""

    return f"""Context from the user's tax documents:

{document_context}

Question:
{query}

Answer using ONLY the provided documents, following the citation
rules above."""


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

# Document-type terms — regex fallback only (_analyze_query_regex).
# The LLM path uses doc_type_category instead.
_DOC_TYPE_TERMS: set[str] = {
    'workpaper',
    'return',
    'schedule',
    'filing',
    'compliance',
    'apportionment',
    'depreciation',
    'reconciliation',
}

# Structured content terms — regex fallback only (_analyze_query_regex).
# The LLM path uses doc_type_category instead.
_STRUCTURED_CONTENT_TERMS: set[str] = {
    'workpaper',
    'worksheet',
    'spreadsheet',
    'trial balance',
    'schedule',
    'detail',
    'breakdown',
    'reconciliation',
    'roll forward',
    'rollforward',
    'computation',
    'calculation',
}

# General (non-tax) document categories — skip metadata filtering for these
_GENERAL_DOC_CATEGORIES: set[str] = {
    'general correspondence',
    'correspondence',
    'email',
    'memo',
    'memorandum',
    'engagement letter',
    'invoice',
    'receipt',
    'letter',
    'internal communication',
}

# Regex-fallback doc_type_category → canonical Weaviate document_category.
# The LLM path now extracts document_category directly; this map is only used
# by the _analyze_query_regex fallback path.
_REGEX_CATEGORY_FALLBACK_MAP: dict[str, str] = {
    'workpaper': 'tax_workpaper',
    'return': 'tax_return',
    'correspondence': 'correspondence',
}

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

    def to_search_params(self) -> 'SearchParameters':
        """Convert to SearchParameters for backward compatibility."""
        return SearchParameters(
            alpha=self.alpha,
            filters=self.filters,
            has_specific_identifiers=self.has_specific_identifiers,
            filter_confidence=self.filter_confidence,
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


def _extract_identity_filters(query: str) -> dict[str, Any]:
    """Extract document identity filters (doc number, binder, filer) from query."""
    filters: dict[str, Any] = {}

    # Document number: #200, document #200, doc 12345
    doc_num_match = re.search(
        r'(?:#(\d+)|document\s+#?(\d+)|doc\s+#?(\d+))',
        query,
        re.IGNORECASE,
    )
    if doc_num_match:
        filters['document_number'] = next(
            g for g in doc_num_match.groups() if g is not None
        )

    # Binder code: C followed by 5+ digits (e.g. C0002161)
    binder_match = re.search(r'\b(C\d{5,})\b', query)
    if binder_match:
        filters['binder_code'] = binder_match.group(1)

    # Filer code: only with contextual keywords to avoid false positives
    filer_match = re.search(
        r'(?:filer|entity|code)\s+([A-Z]{2,5})\b', query, re.IGNORECASE
    )
    if filer_match:
        filters['filer_code'] = filer_match.group(1).upper()

    return filters


def _extract_doc_type(query: str, tax_year: int | None) -> str | None:
    """Extract document type from query via regex form match or keyword fallback."""
    form_match = re.search(
        r'(?:Form\s+)?(CT-?\d+[A-Z]*(?:-[A-Z]+)*|\d{4}[A-Z]?|W-\d+|K-\d+)',
        query,
        re.IGNORECASE,
    )
    if form_match:
        form_number = form_match.group(1).upper()
        # Don't treat the tax year as a form number (e.g. "2021" is a year, not a form)
        if tax_year is None or form_number != str(tax_year):
            return form_number

    # Fallback to keyword-based doc type detection
    doc_type_keywords = {
        'w-2': 'W-2',
        'w2': 'W-2',
        '1040': '1040',
        'schedule': 'Schedule',
        'receipt': 'Receipt',
        'invoice': 'Invoice',
    }
    query_lower = query.lower()
    for keyword, doc_type in doc_type_keywords.items():
        if keyword in query_lower:
            return doc_type

    return None


def _analyze_query_regex(query: str) -> SearchParameters:
    """
    Step 2: Analyze query to determine search parameters.

    Detects specific identifiers (form numbers, tax years, dollar amounts,
    EINs, line numbers) and sets appropriate hybrid search alpha value and
    filters.

    Alpha strategy:
    - 0.3 (keyword-heavy) for exact-match lookups: dollar amounts, EINs, line numbers
    - 0.5 (balanced) for form number queries
    - 0.7 (vector-heavy, default) for conceptual questions

    Args:
        query: User query text

    Returns:
        SearchParameters with alpha, filters, and identifier flags
    """
    logger.info('analyzing_query', query=query)

    # Patterns for specific identifiers
    form_number_pattern = (
        r'\b(Form\s+[\w-]+\d+[\w-]*|'  # "Form CT-1120CU", "Form 1040"
        r'\d{4}[A-Z]?\s+form)\b'  # "1040 form"
    )
    tax_year_pattern = r'\b(20\d{2})\b'
    dollar_amount_pattern = r'\$[\d,]+'
    ein_pattern = r'\b\d{2}-\d{7}\b'
    line_number_pattern = r'\bLine\s+\d+[a-z]?\b'

    # Check for specific identifiers
    has_form_number = bool(re.search(form_number_pattern, query, re.IGNORECASE))
    has_tax_year = bool(re.search(tax_year_pattern, query))
    has_dollar_amount = bool(re.search(dollar_amount_pattern, query))
    has_ein = bool(re.search(ein_pattern, query))
    has_line_number = bool(re.search(line_number_pattern, query, re.IGNORECASE))

    # Exact-match identifiers that benefit from keyword search
    has_exact_match = has_dollar_amount or has_ein or has_line_number
    has_specific_identifiers = has_form_number or has_tax_year or has_exact_match

    # Set alpha based on query type
    if has_exact_match:
        alpha = settings.EXACT_MATCH_ALPHA  # 0.3 keyword-heavy
    elif has_form_number:
        alpha = settings.FORM_QUERY_ALPHA  # 0.5 balanced
    else:
        alpha = settings.DEFAULT_HYBRID_ALPHA  # 0.7 vector-heavy

    # Extract filters
    filters: dict[str, Any] = {}

    # Extract tax year if present
    tax_year_match = re.search(tax_year_pattern, query)
    if tax_year_match:
        filters['tax_year'] = int(tax_year_match.group(1))

    # Extract document type if mentioned
    doc_type = _extract_doc_type(query, filters.get('tax_year'))
    if doc_type:
        filters['doc_type'] = doc_type

    # Extract identity-specific filters (doc number, binder, filer)
    filters.update(_extract_identity_filters(query))

    # Extract jurisdiction from query
    jurisdiction = extract_jurisdiction_from_query(query)
    if jurisdiction:
        filters['jurisdiction'] = jurisdiction

    # Boost keyword weight when query combines a jurisdiction with a
    # document-type term (e.g. "Connecticut compliance workpaper").
    # Semantic search struggles with vocabulary gaps in these cases,
    # but BM25 can match on state names and document-type keywords.
    if (
        alpha == settings.DEFAULT_HYBRID_ALPHA
        and jurisdiction
        and any(term in query.lower() for term in _DOC_TYPE_TERMS)
    ):
        alpha = settings.JURISDICTION_DOC_TYPE_ALPHA

    # Derive query_type from identifier patterns (regex fallback)
    if has_exact_match:
        query_type = 'exact_lookup'
    elif has_form_number:
        query_type = 'form_specific'
    elif has_specific_identifiers:
        query_type = 'document_discovery'
    else:
        query_type = 'conceptual'

    # Detect broadening intent from query keywords (regex fallback)
    _broaden_patterns = [
        r'\b(support|supporting|backup|detail|breakdown|explain|workpaper|schedule)\b',
        r'\b(how\s+(is|was|are|were)\s+.+\s+(calculated|computed|determined))\b',
        r'\b(where\s+does?\s+.+\s+(come\s+from|originate))\b',
    ]
    broaden_search = any(re.search(p, query.lower()) for p in _broaden_patterns)

    # Detect structured KV reference (regex fallback)
    line_match = re.search(r'\bLine\s+(\d+[a-z]?)\b', query, re.IGNORECASE)
    value_question = bool(
        re.search(
            r'\b(what\s+(?:is|was)|how\s+much|amount|value|balance|total)\b',
            query,
            re.IGNORECASE,
        )
    )
    kv_reference = (
        {'line': line_match.group(1)} if (line_match and value_question) else None
    )

    # Doc type category (regex fallback) — scan term sets
    query_lower = query.lower()
    doc_type_category: str | None = None
    for term in _DOC_TYPE_TERMS:
        if term in query_lower:
            doc_type_category = term
            break
    if not doc_type_category:
        for term in _STRUCTURED_CONTENT_TERMS:
            if term in query_lower:
                doc_type_category = term
                break

    # Filter confidence (regex fallback) — all required (conservative)
    filter_confidence = dict.fromkeys(filters, 'required')

    # Translate doc_type_category to canonical document_category filter (regex path)
    if settings.ENABLE_DOC_TYPE_CATEGORY_FILTER and doc_type_category:
        canonical = _REGEX_CATEGORY_FALLBACK_MAP.get(doc_type_category.lower())
        if canonical:
            filters['document_category'] = canonical
            filter_confidence['document_category'] = 'required'

    # Intent-aware doc_type dropping (same logic as LLM path)
    if _should_drop_doc_type_filter(filters):
        dropped_doc_type = filters.pop('doc_type')
        filter_confidence.pop('doc_type', None)
        logger.info(
            'intent_aware_doc_type_dropped',
            dropped_doc_type=dropped_doc_type,
            document_category=filters.get('document_category'),
            doc_type_category=doc_type_category,
            path='regex_fallback',
        )

    logger.info(
        'query_analyzed',
        alpha=alpha,
        filters=filters,
        has_specific_identifiers=has_specific_identifiers,
        has_exact_match=has_exact_match,
        has_form_number=has_form_number,
        query_type=query_type,
        doc_type_category=doc_type_category,
    )

    return SearchParameters(
        alpha=alpha,
        filters=filters,
        has_specific_identifiers=has_specific_identifiers,
        query_type=query_type,
        broaden_search=broaden_search,
        kv_reference=kv_reference,
        doc_type_category=doc_type_category,
        filter_confidence=filter_confidence,
    )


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

    response_text = await call_haiku(
        prompt=f'Query: "{query}"',
        system=QUERY_ANALYSIS_SYSTEM_PROMPT,
        max_tokens=512,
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
    if doc_type_category and doc_type_category.lower() in _GENERAL_DOC_CATEGORIES:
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
    )


async def _analyze_query(query: str) -> SearchParameters:
    """
    Analyze query to extract search parameters.

    Uses LLM (Haiku) for robust extraction, with regex fallback if the
    LLM call fails.

    Args:
        query: User query text

    Returns:
        SearchParameters with alpha, filters, and identifier flags
    """
    try:
        return await _analyze_query_llm(query)
    except Exception as e:
        logger.warning(
            'llm_query_analysis_failed_using_regex_fallback',
            error=str(e),
            query=query[:100],
        )
        return _analyze_query_regex(query)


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


def _adjust_token_budget(
    base_budget: int,
    candidates: list[ChunkCandidate],
    parent_contexts: list[ParentContext] | None = None,
) -> int:
    """Scale token budget by result set diversity and retrieved content size.

    When results span many documents, doc types, or entities, the context
    window needs more room to represent the variety.  When the retrieved
    content itself is large (e.g. table chunks from a multi-state workpaper),
    the budget is raised to fit the reranked hits + parent context.

    Args:
        base_budget: Base token budget from query type
        candidates: Reranked search results
        parent_contexts: Expanded parent contexts (for content-aware sizing)

    Returns:
        Adjusted budget
    """
    # --- Diversity scaling (existing) ---
    diversity_factor = 1.0
    unique_docs = len({c.document_id for c in candidates})
    unique_types = len({c.doc_type for c in candidates if c.doc_type})
    unique_entities = len({c.entity_name for c in candidates if c.entity_name})

    if unique_docs > 5:
        diversity_factor += 0.2
    if unique_types > 2:
        diversity_factor += 0.15
    if unique_entities > 1:
        diversity_factor += 0.15

    diversity_adjusted = int(base_budget * diversity_factor)
    # Cap at the larger of the base budget and MAX_CONTEXT_TOKENS so that
    # query-type budgets (e.g. document_discovery=16k) are never shrunk
    # below their intended floor by the diversity cap.
    diversity_cap = max(base_budget, settings.MAX_CONTEXT_TOKENS)
    result = min(diversity_adjusted, diversity_cap)

    if diversity_factor > 1.0:
        logger.debug(
            'token_budget_adjusted',
            base=base_budget,
            adjusted=result,
            diversity_factor=diversity_factor,
            unique_docs=unique_docs,
            unique_types=unique_types,
            unique_entities=unique_entities,
        )

    # --- Content-aware floor (Phase 10) ---
    # Measure the actual token size of retrieved content.  When it exceeds
    # the diversity-adjusted budget, raise the budget so reranked hits and
    # parent context fit in the context window.
    if settings.ENABLE_CONTENT_AWARE_TOKEN_BUDGET and parent_contexts is not None:
        hit_tokens = sum(_count_tokens(c.content) for c in candidates)
        parent_tokens = sum(
            _count_tokens(pc.parent_content)
            for pc in parent_contexts
            if pc.parent_content
        )
        # ~80 tokens per chunk for source metadata header + separators
        format_overhead = len(candidates) * 80
        content_floor = hit_tokens + parent_tokens + format_overhead

        if content_floor > result:
            content_aware_budget = min(content_floor, settings.CONTENT_AWARE_MAX_TOKENS)
            logger.info(
                'content_aware_token_budget',
                base_budget=base_budget,
                diversity_result=result,
                content_floor=content_floor,
                hit_tokens=hit_tokens,
                parent_tokens=parent_tokens,
                format_overhead=format_overhead,
                content_aware_budget=content_aware_budget,
            )
            result = content_aware_budget

    return result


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

    # Step 6: Deterministic token budget from query type
    token_budget = TOKEN_BUDGET_BY_QUERY_TYPE.get(query_type, 20_000)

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
                # fetch to miss recently-embedded chunks, which makes
                # _classify_chunks drop everything (no chunk_id matches →
                # no hits → no adjacent → 0 context).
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


def _count_tokens(text: str) -> int:
    """Count tokens in text using tiktoken."""
    encoding = tiktoken.get_encoding('cl100k_base')
    return len(encoding.encode(text))


def _classify_chunks(
    all_chunks: list[ChunkCandidate],
    reranked_chunk_ids: set[str],
) -> tuple[list[ChunkCandidate], list[ChunkCandidate], list[ChunkCandidate]]:
    """Classify chunks into reranked hits, adjacent siblings, and remaining siblings.

    Returns:
        Tuple of (hits sorted by score desc, adjacent sorted by page order,
        remaining sorted by page order). Remaining siblings fill the token
        budget after hits and adjacent are exhausted.
    """
    hit_pages: set[int] = set()
    hits: list[ChunkCandidate] = []
    others: list[ChunkCandidate] = []

    for chunk in all_chunks:
        if chunk.chunk_id in reranked_chunk_ids:
            hits.append(chunk)
            if chunk.page_number is not None:
                hit_pages.add(chunk.page_number)
        else:
            others.append(chunk)

    # Adjacent = siblings within ±1 page of any hit
    adjacent_ids: set[str] = set()
    adjacent: list[ChunkCandidate] = []
    for chunk in others:
        if any(abs((chunk.page_number or 0) - hp) <= 1 for hp in hit_pages):
            adjacent.append(chunk)
            adjacent_ids.add(chunk.chunk_id)

    # Remaining = all other siblings (budget-fill tier)
    remaining: list[ChunkCandidate] = [
        chunk for chunk in others if chunk.chunk_id not in adjacent_ids
    ]

    # Safety net: if no chunk_id matched (e.g. eventual consistency caused
    # sibling IDs to diverge), fall back to including all chunks by page
    # order rather than silently dropping the entire context.
    if not hits and all_chunks:
        logger.warning(
            'classify_chunks_no_hits_fallback',
            num_chunks=len(all_chunks),
            num_reranked_ids=len(reranked_chunk_ids),
        )
        adjacent = list(all_chunks)
        remaining = []

    hits.sort(key=lambda c: c.score, reverse=True)
    adjacent.sort(key=lambda c: c.page_number if c.page_number else 0)
    remaining.sort(key=lambda c: c.page_number if c.page_number else 0)

    return hits, adjacent, remaining


def _build_section_label(parent_context: ParentContext) -> str:
    """Build the bracketed section label for a parent context."""
    label = f'[Section: {parent_context.doc_type}'
    if parent_context.section_header:
        label += f', {parent_context.section_header}'
    label += ']'
    return label


async def _assemble_context_window(
    parent_contexts: list[ParentContext],
    reranked_chunk_ids: set[str],
    max_tokens: int | None = None,
) -> str:
    """
    Step 7: Assemble context window with token tracking.

    Uses relevance-aware assembly: reranked hits get priority,
    then adjacent siblings (page ±1) fill remaining budget. Parent
    (Level 1) content is prepended per section for summary context.

    Args:
        parent_contexts: List of parent contexts with expanded chunks
        reranked_chunk_ids: Chunk IDs that the reranker scored (priority)
        max_tokens: Maximum tokens for context window (default from settings)

    Returns:
        Formatted context string with source metadata
    """
    if max_tokens is None:
        max_tokens = settings.MAX_CONTEXT_TOKENS

    logger.info(
        'assembling_context_window',
        num_parent_contexts=len(parent_contexts),
        num_reranked_ids=len(reranked_chunk_ids),
        max_tokens=max_tokens,
    )

    context_parts: list[str] = []
    total_tokens = 0
    budget_exceeded = False

    # Truncation tracking
    total_available = 0
    total_included = 0
    reranked_available = 0
    reranked_included = 0

    # Sort parent contexts by relevance score (desc) so the most
    # relevant sections fill the token budget first, regardless of
    # whether the document has a tax_year or other metadata.
    sorted_contexts = sorted(
        parent_contexts,
        key=lambda pc: pc.max_score,
        reverse=True,
    )

    def _try_add_text(text: str) -> bool:
        """Try to add text to context, return False if budget exceeded."""
        nonlocal total_tokens, budget_exceeded
        tokens = _count_tokens(text)
        if total_tokens + tokens > max_tokens:
            budget_exceeded = True
            return False
        context_parts.append(text)
        total_tokens += tokens
        return True

    def _truncate_to_tokens(text: str, target_tokens: int) -> str:
        """Truncate text to fit within a token budget."""
        encoding = tiktoken.get_encoding('cl100k_base')
        token_ids = encoding.encode(text)
        if len(token_ids) <= target_tokens:
            return text
        truncated = encoding.decode(token_ids[:target_tokens])
        return truncated + '\n[... truncated]'

    # Reserve a fraction of the budget for child chunks so that a large
    # parent section doesn't consume the entire context window.
    parent_budget_fraction = 0.5

    for parent_context in sorted_contexts:
        if budget_exceeded:
            break

        # Prepend parent (Level 1) content as section context.
        # If the parent text exceeds the remaining budget, truncate it
        # to fit rather than skipping entirely — for large multi-state
        # workpapers the parent section contains critical table data.
        if parent_context.parent_content:
            section_label = _build_section_label(parent_context)
            parent_text = f'{section_label}\n{parent_context.parent_content}\n'
            if not _try_add_text(parent_text):
                # Parent section text exceeds budget — truncate to fit
                # within a fraction of the remaining budget so child
                # chunks (actual reranked hits) still have room.
                budget_exceeded = False
                remaining_tokens = max_tokens - total_tokens
                parent_budget = int(remaining_tokens * parent_budget_fraction)
                if parent_budget > 500:
                    label_tokens = _count_tokens(section_label + '\n')
                    content_budget = parent_budget - label_tokens
                    if content_budget > 200:
                        truncated_content = _truncate_to_tokens(
                            parent_context.parent_content, content_budget
                        )
                        truncated_text = f'{section_label}\n{truncated_content}\n'
                        context_parts.append(truncated_text)
                        total_tokens += _count_tokens(truncated_text)
                        logger.info(
                            'parent_content_truncated_to_fit',
                            parent_id=parent_context.parent_id,
                            original_tokens=_count_tokens(parent_text),
                            truncated_tokens=_count_tokens(truncated_text),
                            max_tokens=max_tokens,
                        )
                    else:
                        logger.warning(
                            'parent_content_skipped_budget_too_small',
                            parent_id=parent_context.parent_id,
                            parent_tokens=_count_tokens(parent_text),
                            remaining_tokens=remaining_tokens,
                        )
                else:
                    logger.warning(
                        'parent_content_skipped_budget_too_small',
                        parent_id=parent_context.parent_id,
                        parent_tokens=_count_tokens(parent_text),
                        remaining_tokens=remaining_tokens,
                    )

        hits, adjacent, remaining = _classify_chunks(
            parent_context.child_chunks,
            reranked_chunk_ids,
        )
        total_available += len(hits) + len(adjacent) + len(remaining)
        reranked_available += len(hits)

        # Add chunks in priority order: reranked hits first, then adjacent,
        # then remaining siblings to fill the token budget.
        for chunk in hits + adjacent + remaining:
            if _try_add_text(_format_chunk(chunk)):
                total_included += 1
                if chunk.chunk_id in reranked_chunk_ids:
                    reranked_included += 1
            else:
                break

    num_truncated = total_available - total_included
    num_reranked_truncated = reranked_available - reranked_included

    context = '\n---\n'.join(context_parts)

    logger.info(
        'context_window_assembled',
        total_tokens=total_tokens,
        max_tokens=max_tokens,
        num_chunks_included=total_included,
        num_chunks_truncated=num_truncated,
        num_reranked_chunks_truncated=num_reranked_truncated,
        num_parent_sections=len(parent_contexts),
    )

    if num_reranked_truncated > 0:
        logger.warning(
            'reranked_chunks_truncated',
            num_reranked_truncated=num_reranked_truncated,
            total_tokens=total_tokens,
            max_tokens=max_tokens,
        )

    return context


def _format_chunk(chunk: ChunkCandidate) -> str:
    """Format a chunk with source metadata header for the context window."""
    source_info = f'[Source: {chunk.doc_type}'
    if chunk.original_filename:
        source_info += f', File: {chunk.original_filename}'
    if chunk.entity_name:
        source_info += f', Entity: {chunk.entity_name}'
    source_info += f', Tax Year: {chunk.tax_year}'
    if chunk.filer_code:
        source_info += f', Filer: {chunk.filer_code}'
    if chunk.binder_code:
        source_info += f', Binder: {chunk.binder_code}'
    if chunk.page_number:
        source_info += f', Page: {chunk.page_number}'
    if chunk.section_header:
        source_info += f', Section: {chunk.section_header}'
    if chunk.is_table:
        source_info += ', (Table)'
    source_info += f', ID: {chunk.chunk_id}]'
    return f'{source_info}\n{chunk.content}\n'


async def _generate_claude_sonnet_response(
    system_prompt: str,
    messages: list[dict[str, str]],
) -> str:
    """
    Generate a response using Anthropic Claude Sonnet.

    Args:
        system_prompt: System instructions for the model
        messages: Multi-turn message list (role/content dicts).  The final
                  entry must have role='user' and contain the current query
                  with retrieved document context.

    Returns:
        LLM-generated response text

    Raises:
        ValueError: If ANTHROPIC_API_KEY is not configured
    """
    if not settings.ANTHROPIC_API_KEY:
        msg = 'ANTHROPIC_API_KEY not configured'
        raise ValueError(msg)

    logger.info(
        'generating_claude_sonnet_response',
        num_turns=len(messages),
    )

    model_name = 'claude-sonnet-4-20250514'

    async with langfuse_generation(
        name='chat_response_generation',
        model=model_name,
        input_payload={'system': system_prompt, 'messages': messages},
        model_parameters={
            'max_tokens': settings.LLM_MAX_RESPONSE_TOKENS,
        },
        metadata={'num_turns': len(messages)},
    ) as gen:
        async with anthropic.AsyncAnthropic(
            api_key=settings.ANTHROPIC_API_KEY
        ) as client:
            response = await client.messages.create(
                model=model_name,
                max_tokens=settings.LLM_MAX_RESPONSE_TOKENS,
                system=system_prompt,
                messages=messages,
            )

        output_text = response.content[0].text if response.content else ''
        usage = getattr(response, 'usage', None)
        usage_details = None
        if usage is not None:
            usage_details = {
                'input': getattr(usage, 'input_tokens', 0),
                'output': getattr(usage, 'output_tokens', 0),
            }
        gen.set_output(output_text, usage_details=usage_details)
        return output_text


async def _generate_llm_response(
    query: str,
    context: str,
    external_search_enabled: bool = False,
    conversation_history: list[dict[str, str]] | None = None,
) -> str:
    """
    Steps 8-9: Construct LLM prompt and generate response.

    Constructs a multi-turn message list from prior conversation history plus
    the current query (with retrieved document context), then calls Claude Sonnet.

    Args:
        query: Current user query text
        context: Assembled context window with source metadata
        external_search_enabled: Whether to allow external tax knowledge
        conversation_history: Prior completed turns as list of
            {'message': str, 'response': str} dicts, oldest first.

    Returns:
        LLM-generated response text
    """
    logger.info(
        'generating_llm_response',
        query=query[:100],
        external_search_enabled=external_search_enabled,
        history_turns=len(conversation_history) if conversation_history else 0,
    )

    system_prompt = build_system_prompt(
        include_external_research=external_search_enabled
    )

    # Build multi-turn messages: prior turns use raw messages/responses;
    # the current turn includes the retrieved document context.
    messages: list[dict[str, str]] = []

    for turn in conversation_history or []:
        messages.append({'role': 'user', 'content': turn['message']})
        messages.append({'role': 'assistant', 'content': turn['response']})

    current_user_prompt = build_user_prompt(
        query=query,
        document_context=context,
        include_external_research=external_search_enabled,
    )
    messages.append({'role': 'user', 'content': current_user_prompt})

    llm_response = await _generate_claude_sonnet_response(
        system_prompt=system_prompt,
        messages=messages,
    )

    logger.info(
        'llm_response_generated',
        response_length=len(llm_response),
    )

    return llm_response


async def _parse_and_format_response(
    llm_response: str,
    parent_contexts: list[ParentContext],
) -> dict[str, Any]:
    """
    Step 10: Parse and format response with source citations.

    Extracts citation IDs from LLM output and maps them back to document metadata.
    Handles both [ID: chunk_id] and [DOC: chunk_id] citation formats.

    Args:
        llm_response: Raw LLM response text
        parent_contexts: Parent contexts for mapping chunk IDs to metadata

    Returns:
        Formatted response dictionary with answer and sources
    """
    logger.info('parsing_and_formatting_response')

    # Extract citation IDs using regex (supports both [ID: ...] and [DOC: ...] formats)
    citation_pattern = r'\[(?:ID|DOC):\s*([^\]]+)\]'
    citation_ids = re.findall(citation_pattern, llm_response)

    # Build a map of chunk_id to metadata
    chunk_metadata_map = {}
    for parent_context in parent_contexts:
        for chunk in parent_context.child_chunks:
            chunk_metadata_map[chunk.chunk_id] = {
                'document_id': chunk.document_id,
                'doc_type': chunk.doc_type,
                'tax_year': chunk.tax_year,
                'page_number': chunk.page_number,
                'section_header': chunk.section_header,
                'entity_name': chunk.entity_name,
                'original_filename': chunk.original_filename,
                'filer_code': chunk.filer_code,
                'binder_code': chunk.binder_code,
            }

    # Map citation IDs to metadata
    sources = []
    seen_sources = set()
    unmatched_citations: list[str] = []

    for cid in citation_ids:
        chunk_id = cid.strip()
        if chunk_id in chunk_metadata_map and chunk_id not in seen_sources:
            metadata = chunk_metadata_map[chunk_id]
            source_entry = {
                'chunk_id': chunk_id,
                'document_id': metadata['document_id'],
                'doc_type': metadata['doc_type'],
                'tax_year': metadata['tax_year'],
                'page_number': metadata['page_number'],
                'section_header': metadata['section_header'],
                'entity_name': metadata['entity_name'],
                'original_filename': metadata['original_filename'],
                'filer_code': metadata['filer_code'],
                'binder_code': metadata['binder_code'],
            }
            sources.append(source_entry)
            seen_sources.add(chunk_id)
        elif chunk_id not in seen_sources:
            unmatched_citations.append(chunk_id)

    if unmatched_citations:
        logger.warning(
            'unmatched_citation_ids',
            num_unmatched=len(unmatched_citations),
            unmatched_ids=unmatched_citations[:10],
        )

    logger.info(
        'response_formatted',
        num_citations=len(citation_ids),
        num_unique_sources=len(sources),
        num_unmatched_citations=len(unmatched_citations),
    )

    return {
        'answer': llm_response,
        'sources': sources,
        'num_citations': len(citation_ids),
    }


async def _fetch_conversation_history(
    conversation_id: str,
) -> list[dict[str, Any]]:
    """
    Fetch prior completed messages from the conversation for multi-turn context.

    Calls GET /api/v1/chats/:id/history (service auth) and returns only
    messages that have a non-null response, ordered by createdAt ascending.

    Args:
        conversation_id: The conversation to fetch history for

    Returns:
        List of dicts with 'message' and 'response' keys (completed turns only)
    """
    if not settings.CORE_API_BASE_URL:
        logger.warning(
            'core_api_base_url_not_configured_for_history',
            conversation_id=conversation_id,
        )
        return []

    logger.info('fetching_conversation_history', conversation_id=conversation_id)

    try:
        core_api_client = CoreAPIClient()
        endpoint = f'api/v1/chats/{conversation_id}/history'
        result = await core_api_client.make_request(endpoint=endpoint, method='GET')

        all_messages = result.get('data', {}).get('messages', [])

        # Only include turns where the AI has already responded
        completed = [
            {'message': m['message'], 'response': m['response']}
            for m in all_messages
            if m.get('response') is not None
        ]

        logger.info(
            'conversation_history_fetched',
            conversation_id=conversation_id,
            total_messages=len(all_messages),
            completed_turns=len(completed),
        )

    except Exception as e:
        # Non-fatal: proceed without history if the call fails
        logger.warning(
            'failed_to_fetch_conversation_history',
            conversation_id=conversation_id,
            error=str(e),
        )
        return []
    else:
        return completed


async def _send_response_to_core_api(
    message_id: str,
    response: str,
) -> None:
    """
    Step 11: Send the AI-generated response to the core API.

    Sends a PATCH request to update the chat message with the AI response.

    Args:
        message_id: Unique chat message ID
        response: AI-generated response text

    Raises:
        ValueError: If CORE_API_BASE_URL is not configured
        Exception: If the request fails
    """
    if not settings.CORE_API_BASE_URL:
        logger.warning('core_api_base_url_not_configured', message_id=message_id)
        return

    logger.info('sending_response_to_core_api', message_id=message_id)

    core_api_client = CoreAPIClient()

    endpoint = f'api/v1/chats/{message_id}/response'
    payload = {
        'response': response,
    }

    await core_api_client.make_request(
        endpoint=endpoint,
        method='PATCH',
        data=payload,
    )

    logger.info(
        'response_sent_to_core_api',
        message_id=message_id,
    )


async def get_chunks_by_ids(
    chunk_ids: list[str],
    organization_id: str,
) -> dict[str, Any]:
    """
    Retrieve chunk details by their IDs from Weaviate.

    Fetches chunks and their sibling information to provide position context.
    Searches the organization tenant.

    Args:
        chunk_ids: List of chunk IDs to retrieve
        organization_id: Organization ID (used as tenant)

    Returns:
        Dictionary with 'chunks' list and 'not_found' list
    """
    logger.info(
        'retrieving_chunks_by_ids',
        num_chunk_ids=len(chunk_ids),
        organization_id=organization_id,
    )

    chunks: list[dict[str, Any]] = []
    found_chunk_ids: set[str] = set()

    client = create_weaviate_client()

    try:
        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # Get the organization tenant collection.
        # Match the write-side ConsistencyLevel.ONE used in
        # _batch_insert_chunks — chunks are written with ONE (only 1/3
        # replicas must ACK), so reads at the default QUORUM may be routed
        # to replicas that haven't received the write yet, causing
        # fetch_object_by_id to spuriously return None.
        ensure_tenant_ready(collection, organization_id)
        tenant_collection = collection.with_tenant(
            organization_id
        ).with_consistency_level(ConsistencyLevel.ONE)

        # Diagnostic: log collection info and object count
        try:
            agg = tenant_collection.aggregate.over_all(total_count=True)
            logger.info(
                'chunk_retrieval_diagnostic',
                collection_name=settings.WEAVIATE_COLLECTION_NAME,
                weaviate_url=settings.WEAVIATE_URL,
                organization_id=organization_id,
                total_objects_in_tenant=agg.total_count,
                requested_chunk_ids=chunk_ids,
            )
        except Exception as diag_err:
            logger.warning(
                'chunk_retrieval_diagnostic_failed',
                error=str(diag_err),
            )

        # Search for each chunk (UUID-first with filter fallback,
        # mirroring _fetch_parent_chunk — Weaviate Cloud Flex shards
        # may serve UUID lookups before filter indices are rebuilt).
        # Lazy-loaded scan cache: populated once if any UUID+filter
        # lookups fail, then reused for remaining chunk_ids.
        _scan_cache: dict[str, Any] | None = None

        for chunk_id in chunk_ids:
            if chunk_id in found_chunk_ids:
                continue

            try:
                obj = None

                # Primary: deterministic UUID lookup (not affected by
                # filter index rebuild lag after shard reactivation)
                weaviate_uuid = chunk_id_to_weaviate_uuid(chunk_id)
                try:
                    obj = tenant_collection.query.fetch_object_by_id(
                        weaviate_uuid,
                    )
                    if obj is None:
                        logger.warning(
                            'chunk_uuid_lookup_returned_none',
                            chunk_id=chunk_id,
                            weaviate_uuid=weaviate_uuid,
                            organization_id=organization_id,
                        )
                except Exception as uuid_err:
                    logger.warning(
                        'chunk_uuid_lookup_failed',
                        chunk_id=chunk_id,
                        weaviate_uuid=weaviate_uuid,
                        organization_id=organization_id,
                        error=str(uuid_err),
                        error_type=type(uuid_err).__name__,
                    )

                # Fallback: property filter
                if obj is None:
                    chunk_filter = weaviate.classes.query.Filter.by_property(
                        _ws.PROP_CHUNK_ID
                    ).equal(chunk_id)

                    response = tenant_collection.query.fetch_objects(
                        filters=chunk_filter,
                        limit=1,
                    )

                    if response.objects:
                        obj = response.objects[0]
                        logger.info(
                            'chunk_found_via_filter_fallback',
                            chunk_id=chunk_id,
                        )
                    else:
                        logger.warning(
                            'chunk_filter_fallback_empty',
                            chunk_id=chunk_id,
                            organization_id=organization_id,
                        )

                # Last-resort fallback: unfiltered scan.
                # Weaviate Cloud Flex shards can serve unfiltered reads
                # while UUID and inverted-filter indices are still
                # unavailable after shard reactivation.  Scan all
                # objects once and cache by chunk_id for reuse.
                if obj is None:
                    if _scan_cache is None:
                        _scan_cache = {}
                        try:
                            scan_response = tenant_collection.query.fetch_objects(
                                limit=1000,
                                include_vector=False,
                            )
                            for candidate in scan_response.objects:
                                cid = candidate.properties.get(_ws.PROP_CHUNK_ID)
                                if cid:
                                    _scan_cache[cid] = candidate
                            logger.info(
                                'chunk_scan_cache_built',
                                organization_id=organization_id,
                                scanned_objects=len(scan_response.objects),
                                cached_chunk_ids=len(_scan_cache),
                            )
                        except Exception as scan_err:
                            logger.warning(
                                'chunk_scan_fallback_failed',
                                organization_id=organization_id,
                                error=str(scan_err),
                            )

                    if chunk_id in _scan_cache:
                        obj = _scan_cache[chunk_id]
                        logger.info(
                            'chunk_found_via_scan_fallback',
                            chunk_id=chunk_id,
                            organization_id=organization_id,
                            weaviate_uuid_expected=str(weaviate_uuid),
                            weaviate_uuid_actual=str(obj.uuid),
                        )
                    else:
                        logger.warning(
                            'chunk_scan_fallback_not_found',
                            chunk_id=chunk_id,
                            organization_id=organization_id,
                            scanned_objects=len(_scan_cache),
                        )

                if obj is None:
                    continue
                props = _ws.unpack_chunk_properties(obj)

                # Get sibling information if parent_id exists
                sibling_index = None
                total_siblings = None
                parent_id = props[_ws.PROP_PARENT_ID] or None

                if parent_id:
                    # Fetch all siblings with same parent_id
                    sibling_filter = weaviate.classes.query.Filter.by_property(
                        _ws.PROP_PARENT_ID
                    ).equal(parent_id)

                    sibling_response = tenant_collection.query.fetch_objects(
                        filters=sibling_filter,
                        limit=100,
                    )

                    if sibling_response.objects:
                        # Pre-unpack siblings once, then sort by page_number/chunk_id
                        unpacked_siblings = [
                            _ws.unpack_chunk_properties(s)
                            for s in sibling_response.objects
                        ]
                        unpacked_siblings.sort(
                            key=lambda p: (
                                p[_ws.PROP_PAGE_NUMBER],
                                p[_ws.PROP_CHUNK_ID],
                            )
                        )
                        total_siblings = len(unpacked_siblings)

                        # Find index of current chunk
                        for idx, sibling_props in enumerate(unpacked_siblings):
                            if sibling_props[_ws.PROP_CHUNK_ID] == chunk_id:
                                sibling_index = idx
                                break

                chunk_detail = {
                    'chunk_id': props[_ws.PROP_CHUNK_ID],
                    'document_id': props[_ws.PROP_DOCUMENT_ID],
                    'content': props[_ws.PROP_CONTENT],
                    'page_number': props[_ws.PROP_PAGE_NUMBER] or None,
                    'section_header': props[_ws.PROP_SECTION_HEADER] or None,
                    'doc_type': props[_ws.PROP_DOC_TYPE],
                    'tax_year': props[_ws.PROP_TAX_YEAR],
                    'entity_name': props[_ws.PROP_ENTITY_NAME],
                    'original_filename': props[_ws.PROP_ORIGINAL_FILENAME],
                    'filer_code': props[_ws.PROP_FILER_CODE],
                    'binder_code': props[_ws.PROP_BINDER_CODE],
                    'document_number': props[_ws.PROP_DOCUMENT_NUMBER],
                    'is_table': props[_ws.PROP_IS_TABLE],
                    'parent_id': parent_id,
                    'sibling_index': sibling_index,
                    'total_siblings': total_siblings,
                    'sharepoint_site_id': organization_id,
                }

                chunks.append(chunk_detail)
                found_chunk_ids.add(chunk_id)

            except Exception as e:
                logger.warning(
                    'failed_to_retrieve_chunk',
                    chunk_id=chunk_id,
                    organization_id=organization_id,
                    error=str(e),
                )
                continue

    finally:
        client.close()

    not_found = [cid for cid in chunk_ids if cid not in found_chunk_ids]

    logger.info(
        'chunks_retrieved',
        num_found=len(chunks),
        num_not_found=len(not_found),
    )

    return {
        'chunks': chunks,
        'not_found': not_found,
    }


async def _send_response_with_error_handling(
    message_id: str,
    response: str,
) -> None:
    """Send response to core API with error handling."""
    try:
        await _send_response_to_core_api(
            message_id=message_id,
            response=response,
        )
    except Exception as e:
        logger.exception(
            'failed_to_send_response_to_core_api',
            message_id=message_id,
            error=str(e),
        )


async def _create_early_return_response(
    message_id: str,
    user_id: str | None,
    answer: str,
    success: bool = True,
    error: str | None = None,
    metadata: dict[str, Any] | None = None,
    agent_task_id: str | None = None,
) -> dict[str, Any]:
    """Create and send an early return response."""
    await _send_response_with_error_handling(message_id=message_id, response=answer)

    result = {
        'success': success,
        'message_id': message_id,
        'user_id': user_id,
        'agent_task_id': agent_task_id,
        'answer': answer,
        'sources': [],
    }

    if error:
        result['error'] = error
    if metadata:
        result['metadata'] = metadata

    return result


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


async def process_chat(
    message_id: str,
    conversation_id: str,
    user_id: str | None,
    message: str,
    organization_id: str,
    created_at: str,
    external_search_enabled: bool = False,
    agent_task_id: str | None = None,
) -> dict[str, Any]:
    """
    Process a chat message asynchronously using RAG pipeline.

    Implements a complete retrieval-augmented generation (RAG) pipeline:
    1. Fetch prior conversation history for multi-turn context
    2. Query analysis and parameter detection
    3. Query embedding with caching
    4. Hybrid search (vector + BM25)
    5. Re-ranking with cross-encoder
    6. Parent context expansion (small-to-big retrieval)
    7. Context window assembly with token tracking
    8. LLM prompt construction (multi-turn)
    9. Response generation
    10. Citation parsing and formatting
    11. Send response to core API

    Args:
        message_id: Unique chat message ID (used to PATCH the response)
        conversation_id: Conversation ID (used to fetch prior history)
        user_id: User identifier (None for agent-initiated chats)
        message: Chat message content (user query)
        organization_id: Organization ID (used as tenant)
        created_at: Message creation timestamp (ISO format)
        external_search_enabled: Whether to use external sources to supplement response
        agent_task_id: Agent task ID (set for agent-initiated chats)

    Returns:
        Chat processing result dictionary with answer and sources
    """
    logger.info(
        'processing_chat',
        message_id=message_id,
        conversation_id=conversation_id,
        user_id=user_id,
        agent_task_id=agent_task_id,
        message=message,
        organization_id=organization_id,
        created_at=created_at,
        external_search_enabled=external_search_enabled,
    )

    try:
        # Step 1: Validate inputs
        if not organization_id:
            logger.warning('no_organization_id_provided', message_id=message_id)
            return await _create_early_return_response(
                message_id=message_id,
                user_id=user_id,
                answer='I need an organization ID to search documents.',
                success=False,
                error='No organization ID provided for search',
                agent_task_id=agent_task_id,
            )

        # Step 1b: Fetch prior conversation history for multi-turn context
        conversation_history = await _fetch_conversation_history(conversation_id)

        # Step 2: Analyze query and dispatch to search strategy
        intent = await _dispatch_query(message)

        # Step 3: Generate query embedding + resolve entity aliases (parallel)
        query_embedding, resolved_entity_id = await asyncio.gather(
            _get_query_embedding(message),
            _resolve_query_entity(
                entity_name=intent.filters.get('entity_name'),
                filer_code=intent.filters.get('filer_code'),
                organization_id=organization_id,
            ),
        )

        # Enrich filters with resolved entity_id and drop the text identifiers.
        # entity_id is the canonical entity reference; entity_name/filer_code are
        # removed so no code path can fall back to imprecise text matching for
        # documents stored under coded filer names (e.g. "LPC", "PAR").
        entity_was_resolved = bool(resolved_entity_id)
        if resolved_entity_id:
            intent.filters['entity_id'] = resolved_entity_id
            intent.filters.pop('entity_name', None)
            intent.filters.pop('filer_code', None)
            # Sync filter_confidence so relaxation cascade treats entity_id
            # correctly: remove stale text-field entries, mark entity_id required
            # so it isn't dropped at the optional-filter level (L1).
            intent.filter_confidence.pop('entity_name', None)
            intent.filter_confidence.pop('filer_code', None)
            intent.filter_confidence['entity_id'] = 'required'

        search_params = intent.to_search_params()
        search_params.entity_resolved = entity_was_resolved

        # Single Weaviate client for all retrieval steps (4-7).
        # Eliminates cold-shard gaps between hybrid search, parent expansion,
        # and structured data lookup on Cloud Flex.
        wv_client = create_weaviate_client()
        try:
            wv_collection = wv_client.collections.get(settings.WEAVIATE_COLLECTION_NAME)
            ensure_tenant_ready(wv_collection, organization_id)
            tenant_collection = wv_collection.with_tenant(organization_id)

            # Step 4: Execute hybrid search on Weaviate
            candidates = await _hybrid_search(
                query_embedding=query_embedding,
                search_params=search_params,
                organization_id=organization_id,
                query_text=message,
                top_k=intent.suggested_top_k,
                tenant_collection=tenant_collection,
            )

            # Progressive filter + alpha relaxation (unified cascade)
            relaxation_level_used = 0  # 0 = original filters worked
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
                        message_id=message_id,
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
                        query_text=message,
                        top_k=settings.HYBRID_SEARCH_TOP_K,
                        tenant_collection=tenant_collection,
                    )
                    if candidates:
                        relaxation_level_used = relax_idx
                        break

            # Check if we found any candidates
            if not candidates:
                logger.warning('no_candidates_found', message_id=message_id)
                return await _create_early_return_response(
                    message_id=message_id,
                    user_id=user_id,
                    answer="I couldn't find any relevant information in your documents to answer this question.",
                    metadata={
                        'num_candidates': 0,
                        'num_reranked': 0,
                        'num_sources': 0,
                    },
                    agent_task_id=agent_task_id,
                )

            # Step 5: Re-rank candidates with cross-encoder
            reranked_candidates = await _rerank_candidates(
                query=message,
                candidates=candidates,
                top_k=20,  # Select top 20 after re-ranking
            )

            # Step 5b: Automatic query broadening
            # Type mismatch and document concentration trigger unconditionally.
            # Diversity gap requires intent.broaden_search (LLM-determined).
            target_doc_type = intent.filters.get('doc_type') or intent.doc_type_category
            _, broadening_reason = _results_need_broadening(
                reranked_candidates, target_doc_type=target_doc_type
            )
            should_execute_broadening = broadening_reason in (
                'type_mismatch',
                'document_concentration',
            ) or (intent.broaden_search and broadening_reason == 'diversity_gap')

            if should_execute_broadening:
                existing_doc_ids = {c.document_id for c in reranked_candidates}
                broadened_candidates = await _broaden_search(
                    query_embedding=query_embedding,
                    search_params=search_params,
                    organization_id=organization_id,
                    query_text=message,
                    existing_doc_ids=existing_doc_ids,
                    broadening_reason=broadening_reason,
                    target_doc_type=target_doc_type,
                    tenant_collection=tenant_collection,
                )

                if broadened_candidates:
                    broadened_reranked = await _rerank_candidates(
                        query=message,
                        candidates=broadened_candidates,
                        top_k=10,
                    )

                    reranked_candidates = reranked_candidates + broadened_reranked

                    logger.info(
                        'query_broadened',
                        message_id=message_id,
                        broadening_reason=broadening_reason,
                        original_count=len(existing_doc_ids),
                        broadened_count=len(broadened_reranked),
                    )

            # Step 5c: Same-document expansion
            # When document_concentration broadening fired, the dominant document
            # likely has many more relevant chunks that were excluded by
            # jurisdiction / category filters.  Backfill from that document so
            # the context window has more material to work with.
            same_doc_expanded = False
            if (
                settings.ENABLE_SAME_DOC_EXPANSION
                and should_execute_broadening
                and broadening_reason == 'document_concentration'
            ):
                expansion_doc_counts: dict[str, int] = {}
                for c in reranked_candidates:
                    expansion_doc_counts[c.document_id] = (
                        expansion_doc_counts.get(c.document_id, 0) + 1
                    )
                dominant_doc_id = max(
                    expansion_doc_counts,
                    key=lambda d: expansion_doc_counts[d],
                )

                existing_chunk_ids = {c.chunk_id for c in reranked_candidates}
                expansion_candidates = await _expand_concentrated_document(
                    query_embedding=query_embedding,
                    query_text=message,
                    document_id=dominant_doc_id,
                    existing_chunk_ids=existing_chunk_ids,
                    organization_id=organization_id,
                    alpha=search_params.alpha,
                    tenant_collection=tenant_collection,
                )

                if expansion_candidates:
                    expansion_reranked = await _rerank_candidates(
                        query=message,
                        candidates=expansion_candidates,
                        top_k=15,
                    )
                    reranked_candidates = reranked_candidates + expansion_reranked
                    same_doc_expanded = True
                    logger.info(
                        'same_document_expansion',
                        message_id=message_id,
                        document_id=dominant_doc_id,
                        expansion_candidates=len(expansion_candidates),
                        after_rerank=len(expansion_reranked),
                    )

            # Detect potential retrieval miss for document_discovery queries.
            # When a discovery query returns results from very few unique documents
            # (≤2), it likely indicates the requested documents weren't retrieved —
            # the model should surface this gap rather than answer confidently.
            unique_source_count = len({c.document_id for c in reranked_candidates})
            low_source_diversity = (
                intent.query_type == 'document_discovery'
                and bool(reranked_candidates)
                and unique_source_count <= 2
            )

            # Step 6: Expand to parent context (small-to-big retrieval)
            parent_contexts = await _expand_to_parent_context(
                candidates=reranked_candidates,
                organization_id=organization_id,
                tenant_collection=tenant_collection,
            )

            # Check if we have any parent contexts
            if not parent_contexts:
                logger.warning('no_parent_contexts_found', message_id=message_id)
                return await _create_early_return_response(
                    message_id=message_id,
                    user_id=user_id,
                    answer="I found some relevant chunks but couldn't retrieve their full context. Please try rephrasing your question.",
                    metadata={
                        'num_candidates': len(candidates),
                        'num_reranked': len(reranked_candidates),
                        'num_sources': 0,
                    },
                    agent_task_id=agent_task_id,
                )

            # Step 7: Assemble context window with token budget from query type
            # Phase 7: Scale budget by result set diversity
            effective_budget = intent.token_budget
            if settings.ENABLE_DYNAMIC_TOKEN_BUDGET and reranked_candidates:
                effective_budget = _adjust_token_budget(
                    intent.token_budget,
                    reranked_candidates,
                    parent_contexts=parent_contexts,
                )

            reranked_chunk_ids = {c.chunk_id for c in reranked_candidates}
            context = await _assemble_context_window(
                parent_contexts=parent_contexts,
                reranked_chunk_ids=reranked_chunk_ids,
                max_tokens=effective_budget,
            )

            # When a document-discovery query returns very few unique sources, prepend
            # a retrieval note so the model flags the potential gap to the user
            # rather than answering confidently from incomplete evidence.
            if low_source_diversity:
                logger.warning(
                    'document_discovery_low_source_diversity',
                    message_id=message_id,
                    unique_source_count=unique_source_count,
                    query_type=intent.query_type,
                )
                context = (
                    f'[RETRIEVAL NOTE: This document discovery query returned results '
                    f'from only {unique_source_count} unique source(s). '
                    f'Additional relevant documents may not have been retrieved. '
                    f'Flag any potential gaps in your response rather than answering '
                    f'confidently from partial evidence.]\n\n'
                ) + context

            # P5: Append structured data lookup results if applicable
            if intent.should_search_structured:
                structured_context = await _search_structured_data(
                    search_params=search_params,
                    organization_id=organization_id,
                    kv_reference=intent.kv_reference,
                    tenant_collection=tenant_collection,
                )
                if structured_context:
                    context = context + '\n' + structured_context
        finally:
            wv_client.close()

        # Steps 8-9: Generate LLM response (multi-turn)
        llm_response = await _generate_llm_response(
            query=message,
            context=context,
            external_search_enabled=external_search_enabled,
            conversation_history=conversation_history,
        )

        # Step 10: Parse and format response with citations
        formatted_response = await _parse_and_format_response(
            llm_response=llm_response,
            parent_contexts=parent_contexts,
        )

        # Step 11: Send response to core API
        await _send_response_with_error_handling(
            message_id=message_id,
            response=formatted_response['answer'],
        )

        # Compute retrieval quality feedback metrics
        cited_chunk_ids = {s['chunk_id'] for s in formatted_response['sources']}
        reranked_chunk_ids_set = {c.chunk_id for c in reranked_candidates}
        unused_chunks = reranked_chunk_ids_set - cited_chunk_ids
        unused_chunk_ratio = len(unused_chunks) / max(len(reranked_chunk_ids_set), 1)

        doc_counts: dict[str, int] = {}
        for c in reranked_candidates:
            doc_counts[c.document_id] = doc_counts.get(c.document_id, 0) + 1
        single_doc_ratio = (
            max(doc_counts.values()) / max(len(reranked_candidates), 1)
            if doc_counts
            else 0.0
        )

        retrieval_feedback = {
            'unused_chunk_ratio': round(unused_chunk_ratio, 3),
            'single_doc_ratio': round(single_doc_ratio, 3),
            'broadening_triggered': should_execute_broadening,
            'broadening_reason': broadening_reason
            if should_execute_broadening
            else None,
            'relaxation_level_used': relaxation_level_used,
            'filter_fields_used': [
                k for k, v in search_params.filters.items() if v is not None
            ],
            'entity_resolved': entity_was_resolved,
            'unique_source_count': unique_source_count,
            'low_source_diversity': low_source_diversity,
            'same_doc_expanded': same_doc_expanded,
            'content_aware_budget_applied': effective_budget != intent.token_budget
            and settings.ENABLE_CONTENT_AWARE_TOKEN_BUDGET,
            'effective_token_budget': effective_budget,
        }

        logger.info(
            'chat_processed_successfully',
            message_id=message_id,
            conversation_id=conversation_id,
            user_id=user_id,
            agent_task_id=agent_task_id,
            num_candidates=len(candidates),
            num_reranked=len(reranked_candidates),
            num_parent_contexts=len(parent_contexts),
            num_sources=len(formatted_response['sources']),
            history_turns=len(conversation_history),
            **retrieval_feedback,
        )

        return {
            'success': True,
            'message_id': message_id,
            'conversation_id': conversation_id,
            'user_id': user_id,
            'agent_task_id': agent_task_id,
            'message': message,
            'answer': formatted_response['answer'],
            'sources': formatted_response['sources'],
            'metadata': {
                'num_candidates': len(candidates),
                'num_reranked': len(reranked_candidates),
                'num_parent_contexts': len(parent_contexts),
                'num_sources': len(formatted_response['sources']),
                'num_citations': formatted_response['num_citations'],
                'history_turns': len(conversation_history),
                'search_params': {
                    'alpha': search_params.alpha,
                    'filters': search_params.filters,
                    'has_specific_identifiers': search_params.has_specific_identifiers,
                },
                'retrieval_feedback': retrieval_feedback,
            },
            'created_at': created_at,
        }

    except Exception as e:
        logger.exception(
            'chat_processing_failed',
            message_id=message_id,
            conversation_id=conversation_id,
            user_id=user_id,
            agent_task_id=agent_task_id,
            error=str(e),
        )

        answer = 'An error occurred while processing your question. Please try again.'

        # Send error response to core API
        await _send_response_with_error_handling(
            message_id=message_id,
            response=answer,
        )

        return {
            'success': False,
            'message_id': message_id,
            'conversation_id': conversation_id,
            'user_id': user_id,
            'agent_task_id': agent_task_id,
            'error': str(e),
            'answer': answer,
            'sources': [],
        }
