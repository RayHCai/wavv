"""
URL classifier with tiered deterministic scoring and LLM fallback.

Tiers:
  1. Instant skip — regex patterns that always reject
  2. Instant boost — high-confidence content signals
  3. Anchor text signals — keyword scoring
  4. URL path heuristics — depth, dates, IDs
  5. Domain-specific overrides — per-source seed/path config

When the deterministic score is ambiguous (between -0.2 and 0.5),
the URL is escalated to an LLM (Anthropic Haiku) for classification.
"""

import re
from dataclasses import dataclass
from enum import StrEnum
from fnmatch import fnmatch
from urllib.parse import urlparse

import anthropic
import structlog
from langfuse.decorators import langfuse_context, observe

logger = structlog.get_logger()


# ── Tier 1: Instant skip patterns ─────────────────────────────────────────────

SKIP_EXTENSIONS = re.compile(
    r'\.(css|js|ico|woff2?|ttf|eot|svg|png|jpe?g|gif|webp|mp3|mp4|avi|mov|wmv|woff|map|json)(\?.*)?$',
    re.IGNORECASE,
)
SKIP_SCHEMES = re.compile(r'^(mailto:|tel:|javascript:|data:|ftp:)')
SKIP_TRACKING = re.compile(r'(utm_|fbclid|gclid|mc_eid|_ga=|ref=|affiliate=)')
SKIP_AUTH = re.compile(
    r'/(login|signin|sign-in|logout|register|signup|sign-up|forgot-password|'
    r'reset-password|my-?account|profile|preferences|settings|sso|oauth|callback)(/|$|\?)',
    re.IGNORECASE,
)
SKIP_PORTALS = re.compile(
    r'/(online-?filing|e-?file|pay(ment)?|taxpayer-?(portal|services)|calculator|'
    r'estimator|lookup|check-?status|where-?is-?my-?refund)(/|$|\?)',
    re.IGNORECASE,
)
SKIP_UTILITY = re.compile(
    r'/(print|email|share|forward|subscribe|unsubscribe|rss|feed|sitemap\.xml|'
    r'robots\.txt|calendar|events?/\d{4}/\d{2}|archive/page/\d+)(/|$|\?)',
    re.IGNORECASE,
)
SKIP_SEARCH = re.compile(
    r'/(search|results|query|find)\b|\?.*[&?](q|query|search|keyword)=|[?&]page=\d+',
    re.IGNORECASE,
)
SKIP_EXTERNAL = re.compile(
    r'^https?://(www\.)?(facebook|twitter|x|linkedin|instagram|youtube|tiktok)\.',
    re.IGNORECASE,
)
SKIP_DUPLICATES = re.compile(
    r'/(print|amp|mobile|text-only|accessible-version)/',
    re.IGNORECASE,
)

_SKIP_PATTERNS = [
    SKIP_EXTENSIONS,
    SKIP_SCHEMES,
    SKIP_TRACKING,
    SKIP_AUTH,
    SKIP_PORTALS,
    SKIP_UTILITY,
    SKIP_SEARCH,
    SKIP_EXTERNAL,
    SKIP_DUPLICATES,
]


# ── Tier 2: Instant boost patterns ────────────────────────────────────────────

CONTENT_EXTENSIONS = re.compile(
    r'\.(pdf|xlsx?|csv|docx?|rtf|xml|zip)(\?.*)?$',
    re.IGNORECASE,
)
IRS_CONTENT = re.compile(
    r'irs\.gov/(pub|irb|drop|newsroom/\d+|forms-pubs)',
    re.IGNORECASE,
)
STATE_CONTENT = re.compile(
    r'/(notice|bulletin|ruling|regulation|advisory|announcement|guidance|directive|'
    r'policy-?statement|technical-?memo|letter-?ruling|determination)s?(/|-)\d+',
    re.IGNORECASE,
)
TAX_DOC_NUMBERS = re.compile(
    r'/(SN|AN|TSB|LR|IP|PS|REG|TD|RR|RP|RIN|Notice|Rev\.?\s*Proc|Rev\.?\s*Rul)'
    r'[-\s]?\d{2,4}[-(/]\d+',
    re.IGNORECASE,
)
FEDERAL_PATTERNS = re.compile(
    r'/(irb|internal-revenue-bulletin|federal-register)/\d{4}[-/]\d+',
    re.IGNORECASE,
)
FORMS_PATTERNS = re.compile(
    r'/(form|instruction|publication|schedule)s?[-/]\w+[-/]\d{4}',
    re.IGNORECASE,
)

_DOCUMENT_PATTERNS = [
    STATE_CONTENT,
    TAX_DOC_NUMBERS,
    FEDERAL_PATTERNS,
    FORMS_PATTERNS,
]


# ── Tier 3: Anchor text signals ───────────────────────────────────────────────

POSITIVE_ANCHOR = [
    'notice',
    'bulletin',
    'ruling',
    'regulation',
    'guidance',
    'advisory',
    'announcement',
    'directive',
    'memo',
    'memorandum',
    'policy',
    'update',
    'amendment',
    'revision',
    'effective',
    'tax',
    'income',
    'corporate',
    'withholding',
    'apportionment',
    'nexus',
    'filing',
    'compliance',
    'assessment',
    'audit',
    'download',
    'pdf',
    'full text',
    'read more',
    'view document',
    'publication',
    'form',
    'instruction',
    'schedule',
    'revenue',
    'procedure',
    'determination',
    'letter ruling',
]

NEGATIVE_ANCHOR = [
    'login',
    'sign in',
    'register',
    'subscribe',
    'contact us',
    'careers',
    'jobs',
    'about us',
    'privacy policy',
    'terms',
    'disclaimer',
    'accessibility',
    'sitemap',
    'help',
    'faq',
    'video',
    'podcast',
    'webinar',
    'event',
    'conference',
    'share on',
    'tweet',
    'follow us',
    'newsletter signup',
    'print this',
    'email this',
]


# ── Tier 4: URL path heuristics ───────────────────────────────────────────────

DATE_IN_PATH = re.compile(r'/\d{4}/\d{2}(/\d{2})?/')
DOC_ID_IN_PATH = re.compile(r'/\d{4,}(/|$)')


# ── Classification result ─────────────────────────────────────────────────────


class ClassifyAction(StrEnum):
    VISIT = 'visit'
    SKIP = 'skip'
    ESCALATE = 'escalate'


@dataclass
class ClassifyDecision:
    action: ClassifyAction
    url_type: str  # CONTENT | NAVIGATION | UNKNOWN
    confidence: float
    reason: str


# ── Scope helpers ─────────────────────────────────────────────────────────────


def _matches_allowed_paths(
    url: str, source_config: dict, *, path: str | None = None
) -> bool:
    """Return True if the URL's path matches at least one allowedPathPattern."""
    allowed = source_config.get('allowedPathPatterns', [])
    if not allowed:
        return True  # no restrictions → allow all

    if path is None:
        path = urlparse(url).path
    return any(fnmatch(path, pat) for pat in allowed)


def _matches_denied_paths(
    url: str, source_config: dict, *, path: str | None = None
) -> bool:
    """Return True if the URL's path matches a deniedPathPattern."""
    denied = source_config.get('deniedPathPatterns', [])
    if not denied:
        return False

    if path is None:
        path = urlparse(url).path
    return any(pat in path or fnmatch(path, pat) for pat in denied)


# ── Scoring weights ──────────────────────────────────────────────────────────

_SCORE_CONTENT_EXTENSION = 0.9
_SCORE_IRS_CONTENT = 0.5
_SCORE_DOCUMENT_PATTERN = 0.5
_SCORE_SEED_PATH_PROXIMITY = 0.3
_SCORE_POSITIVE_ANCHOR = 0.15
_SCORE_NEGATIVE_ANCHOR = 0.3
_SCORE_DATE_IN_PATH = 0.2
_SCORE_DOC_ID_IN_PATH = 0.15
_SCORE_PARENT_NAVIGATION = 0.1
_SCORE_DEPTH_PENALTY = 0.15
_SCORE_MAX_DEPTH = 6

_THRESHOLD_VISIT = 0.5
_THRESHOLD_SKIP = -0.2


# ── Deterministic scoring ─────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class ScoreResult:
    """Raw deterministic score for a URL (no side effects, no LLM)."""

    score: float
    is_file_content: bool
    anchor_positive_hits: int
    anchor_negative_hits: int
    path_depth: int


def compute_deterministic_score(
    url: str,
    anchor_text: str | None,
    parent_url_type: str | None,
    source_config: dict,
    *,
    _url_path: str | None = None,
) -> ScoreResult:
    """Compute the raw deterministic heuristic score for a URL.

    Returns a ``ScoreResult`` with the numeric score (higher = more
    promising) and a flag indicating whether the URL looks like a
    downloadable file.  This function is **pure** — no I/O, no logging,
    no LLM calls — and is safe to call at enqueue time for priority
    computation.
    """
    score = 0.0
    is_file_content = False

    # ── Tier 2: strong content signals ──
    if CONTENT_EXTENSIONS.search(url):
        score += _SCORE_CONTENT_EXTENSION
        is_file_content = True

    if IRS_CONTENT.search(url):
        score += _SCORE_IRS_CONTENT

    for pattern in _DOCUMENT_PATTERNS:
        if pattern.search(url):
            score += _SCORE_DOCUMENT_PATTERN
            is_file_content = True
            break

    # ── Tier 5: domain-specific boosts (seed path proximity) ──
    url_path = _url_path if _url_path is not None else urlparse(url).path
    for seed in source_config.get('seedUrls', []):
        if url_path.startswith(seed.rstrip('/')):
            score += _SCORE_SEED_PATH_PROXIMITY
            break

    # ── Tier 3: anchor text ──
    anchor_lower = (anchor_text or '').lower()
    positive_hits = sum(1 for kw in POSITIVE_ANCHOR if kw in anchor_lower)
    negative_hits = sum(1 for kw in NEGATIVE_ANCHOR if kw in anchor_lower)
    score += (positive_hits * _SCORE_POSITIVE_ANCHOR) - (
        negative_hits * _SCORE_NEGATIVE_ANCHOR
    )

    # ── Tier 4: path heuristics ──
    if DATE_IN_PATH.search(url):
        score += _SCORE_DATE_IN_PATH
    if DOC_ID_IN_PATH.search(url):
        score += _SCORE_DOC_ID_IN_PATH
    if parent_url_type == 'NAVIGATION':
        score += _SCORE_PARENT_NAVIGATION

    # Depth penalty (only for non-content paths deeper than _SCORE_MAX_DEPTH segments)
    path_segments = [s for s in url_path.split('/') if s]
    if len(path_segments) > _SCORE_MAX_DEPTH and not is_file_content:
        score -= _SCORE_DEPTH_PENALTY * (len(path_segments) - _SCORE_MAX_DEPTH)

    return ScoreResult(
        score=score,
        is_file_content=is_file_content,
        anchor_positive_hits=positive_hits,
        anchor_negative_hits=negative_hits,
        path_depth=len(path_segments),
    )


# ── Deterministic classifier ─────────────────────────────────────────────────


def classify_link(
    url: str,
    anchor_text: str | None,
    parent_url_type: str | None,
    source_config: dict,
) -> ClassifyDecision:
    """Score a URL using deterministic tiered rules.

    Returns a ClassifyDecision with action (visit/skip/escalate),
    inferred url_type, confidence, and reason.
    """
    # ── Tier 1: instant kills ──
    for pattern in _SKIP_PATTERNS:
        if pattern.search(url):
            logger.debug(
                'classify_skip',
                url=url,
                matched_pattern=pattern.pattern[:60],
                reason='skip_pattern',
            )
            return ClassifyDecision(
                action=ClassifyAction.SKIP,
                url_type='UNKNOWN',
                confidence=1.0,
                reason='skip_pattern',
            )

    # Parse URL path once for all path-based checks.
    url_path = urlparse(url).path

    # ── Scope checks ──
    if not _matches_allowed_paths(url, source_config, path=url_path):
        logger.debug('classify_skip', url=url, reason='out_of_scope')
        return ClassifyDecision(
            action=ClassifyAction.SKIP,
            url_type='UNKNOWN',
            confidence=1.0,
            reason='out_of_scope',
        )
    if _matches_denied_paths(url, source_config, path=url_path):
        logger.debug('classify_skip', url=url, reason='denied_path')
        return ClassifyDecision(
            action=ClassifyAction.SKIP,
            url_type='UNKNOWN',
            confidence=1.0,
            reason='denied_path',
        )

    # ── Deterministic scoring ──
    result = compute_deterministic_score(
        url, anchor_text, parent_url_type, source_config, _url_path=url_path
    )
    score = result.score
    is_file_content = result.is_file_content

    # ── Determine url_type ──
    if is_file_content:
        url_type = 'CONTENT'
    elif (
        url_path.endswith('/')
        or url_path == ''
        or not url_path.rsplit('/', 1)[-1].count('.')
    ):
        url_type = 'NAVIGATION'
    else:
        url_type = 'UNKNOWN'

    # ── Decision ──
    if score >= _THRESHOLD_VISIT:
        decision = ClassifyDecision(
            action=ClassifyAction.VISIT,
            url_type=url_type,
            confidence=min(score, 1.0),
            reason='deterministic',
        )
    elif score <= _THRESHOLD_SKIP:
        decision = ClassifyDecision(
            action=ClassifyAction.SKIP,
            url_type='UNKNOWN',
            confidence=abs(score),
            reason='deterministic_low_score',
        )
    else:
        # Ambiguous → escalate to LLM
        decision = ClassifyDecision(
            action=ClassifyAction.ESCALATE,
            url_type='UNKNOWN',
            confidence=score,
            reason='low_confidence',
        )

    logger.debug(
        'classify_result',
        url=url,
        action=decision.action,
        url_type=decision.url_type,
        score=round(score, 3),
        confidence=round(decision.confidence, 3),
        reason=decision.reason,
        anchor_positive=result.anchor_positive_hits,
        anchor_negative=result.anchor_negative_hits,
        depth=result.path_depth,
        is_file_content=is_file_content,
    )
    return decision


# ── LLM fallback classifier ──────────────────────────────────────────────────

_LLM_SYSTEM = (
    'You are a URL classifier for a tax/government document crawler. '
    'Respond with EXACTLY one line in the format TYPE|CONFIDENCE where '
    'TYPE is CONTENT, NAVIGATION, or SKIP and CONFIDENCE is a float 0-1.'
)

_LLM_PROMPT = """Classify this URL:

URL: {url}
Anchor text: {anchor}
Parent page: {parent}
Source domain: {domain}

- CONTENT: A document, notice, bulletin, ruling, form, publication, or other substantive tax/legal content.
- NAVIGATION: An index page, listing page, category page, or hub that links to content pages.
- SKIP: Not relevant (utility page, login, about, contact, media, etc.)

Reply: TYPE|CONFIDENCE"""


@observe(name='llm_classify')
async def llm_classify(
    url: str,
    anchor_text: str | None,
    parent_url: str | None,
    source_domain: str,
    api_key: str,
) -> ClassifyDecision:
    """Call Anthropic Haiku to classify an ambiguous URL."""
    langfuse_context.update_current_observation(
        metadata={'url': url, 'source_domain': source_domain, 'parent_url': parent_url},
    )

    prompt = _LLM_PROMPT.format(
        url=url,
        anchor=anchor_text or 'N/A',
        parent=parent_url or 'N/A',
        domain=source_domain,
    )

    try:
        client = anthropic.AsyncAnthropic(api_key=api_key)
        response = await client.messages.create(
            model='claude-haiku-4-5-20251001',
            max_tokens=20,
            system=_LLM_SYSTEM,
            messages=[{'role': 'user', 'content': prompt}],
        )

        result = response.content[0].text.strip()
        parts = result.split('|')

        if len(parts) == 2:
            raw_type = parts[0].strip().upper()
            confidence = float(parts[1].strip())

            if raw_type == 'SKIP':
                logger.info(
                    'llm_classify_result',
                    url=url,
                    action='skip',
                    url_type='UNKNOWN',
                    confidence=confidence,
                    raw=result,
                )
                return ClassifyDecision(
                    action=ClassifyAction.SKIP,
                    url_type='UNKNOWN',
                    confidence=confidence,
                    reason='llm_skip',
                )
            if raw_type in ('CONTENT', 'NAVIGATION'):
                logger.info(
                    'llm_classify_result',
                    url=url,
                    action='visit',
                    url_type=raw_type,
                    confidence=confidence,
                    raw=result,
                )
                return ClassifyDecision(
                    action=ClassifyAction.VISIT,
                    url_type=raw_type,
                    confidence=confidence,
                    reason='llm_classify',
                )

        # Parsing failure — visit conservatively as UNKNOWN
        logger.warning('llm_classify_parse_error', url=url, raw=result)
        return ClassifyDecision(
            action=ClassifyAction.VISIT,
            url_type='UNKNOWN',
            confidence=0.3,
            reason='llm_parse_error',
        )

    except Exception:
        logger.warning('llm_classify_failed', url=url, exc_info=True)
        return ClassifyDecision(
            action=ClassifyAction.VISIT,
            url_type='UNKNOWN',
            confidence=0.3,
            reason='llm_error',
        )
