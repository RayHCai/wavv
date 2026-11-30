"""WAVV MCP Server — exposes core-api operations as MCP tools for agents."""

import functools
import inspect
import json

from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings

from app.core_api_client import CoreAPIError, core_api
from app.settings import settings

mcp = FastMCP(
    'wavv',
    instructions=(
        'WAVV platform tools. Use document tools to inspect and download '
        'documents and OCR text. Use search_project_management to find '
        'projects, tasks, and comments by keyword, then get_pm_entity to '
        'drill into individual items.'
    ),
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=settings.MCP_ALLOWED_HOSTS,
    ),
)


# ── Helpers ─────────────────────────────────────────────────────────────


def _fmt(data: dict) -> str:
    """Return pretty-printed JSON for tool responses."""
    return json.dumps(data, indent=2, default=str)


def _mcp_tool(api_method_name: str | None = None):
    """Register an MCP tool that delegates to a CoreAPIClient method.

    The decorated function only needs a signature and docstring — the body
    is never executed.  The wrapper calls the core_api method whose name
    matches the function (or *api_method_name* if provided), formats the
    result as JSON, and returns it.
    """

    def decorator(fn):
        name = api_method_name or fn.__name__
        api_method = getattr(core_api, name)

        @functools.wraps(fn)
        async def wrapper(*args, **kwargs):
            try:
                result = await api_method(*args, **kwargs)
            except CoreAPIError as exc:
                raise ToolError(str(exc)) from exc
            return _fmt(result)

        wrapper.__signature__ = inspect.signature(fn)
        return mcp.tool()(wrapper)

    return decorator


# ── Document Tools ──────────────────────────────────────────────────────


@_mcp_tool()
async def get_document(document_id: str) -> str:
    """Fetch the full document record by ID.

    Returns the complete document object (title, filename, mimeType, size,
    timestamps, organizationId, s3Key, ocrS3Key, and other metadata) wrapped
    as { document }. Use this to inspect a document's properties — for
    example to check whether OCR has completed (ocrS3Key is set) or to read
    its filename/mime type before deciding how to download it.

    Access is restricted to documents in the agent's own organization;
    cross-org lookups will fail with a permission error. Returns an error
    if no document exists for the given ID.
    """


@_mcp_tool()
async def get_document_download_url(document_id: str) -> str:
    """Get a pre-signed S3 URL to download the original (raw) document file.

    This tool only generates the URL — it does NOT download the file.
    After receiving the signedS3Url in the response, you MUST call the
    download_file tool with that URL to actually retrieve the file contents.

    Use this when you need the unmodified source file — e.g. a PDF, image,
    or office document — rather than its extracted text. For text content,
    prefer get_document_ocr_download_url instead.

    Returns { signedS3Url, expiresIn, documentId, filename, originalName,
    mimeType }. The URL is valid for 1 hour (expiresIn is fixed at 3600
    and cannot be customized on this endpoint).

    Fails if the document has no underlying S3 file, if it does not exist,
    or if it belongs to a different organization than the caller.
    """


@_mcp_tool()
async def get_ocr_download_url(s3_key: str, expires_in: int = 3600) -> str:
    """Resolve an OCR S3 key back to its document and get a download URL
    for the OCR-extracted text file.

    This tool only generates the URL — it does NOT download the file.
    After receiving the signedS3Url in the response, you MUST call the
    download_file tool with that URL to actually retrieve the file contents.

    Use this when you already have an OCR S3 key in hand — typically from a
    citation, chunk, or search result — and need both the downloadable text
    and the document it came from. If you only have a document ID, use
    get_document_ocr_download_url instead.

    Returns { signedS3Url, expiresIn, documentId, originalName,
    sharepointSiteId, organizationId }. Unlike the by-ID variant, expiresIn
    is configurable here.

    Fails with not-found if no document matches the given OCR S3 key, and
    enforces organization isolation (the resolved document must belong to
    the agent's organization).

    Args:
        s3_key: The S3 object key of the OCR output file to resolve.
        expires_in: Signed URL TTL in seconds (default 3600).
    """


@_mcp_tool()
async def get_document_ocr_download_url(document_id: str) -> str:
    """Get a pre-signed S3 URL to download a document's OCR-extracted text
    by document ID.

    This tool only generates the URL — it does NOT download the file.
    After receiving the signedS3Url in the response, you MUST call the
    download_file tool with that URL to actually retrieve the file contents.

    Two-step workflow:
    1. Call this tool → receive signedS3Url
    2. Call download_file(url=signedS3Url) → receive local file path

    Returns { signedS3Url, expiresIn, documentId, filename, originalName }.
    The URL is valid for 1 hour (expiresIn is fixed at 3600).

    Fails if OCR has not yet been produced for the document (no ocrS3Key),
    if the document does not exist, or if it belongs to a different
    organization than the caller. If OCR is unavailable, you can still
    retrieve the raw file with get_document_download_url.
    """


# ── PM Search & Focused Fetch ──────────────────────────────────────────


@_mcp_tool('pm_search')
async def search_project_management(
    query: str,
    entity_type: str | None = None,
    project_id: str | None = None,
    limit: int | None = None,
) -> str:
    """Search across all project management data — projects, tasks, and
    comments — using full-text search with relevance ranking.

    Returns a ranked list of matches, each with: entity_type, entity_id,
    title, highlighted snippet, relevance rank, parent project_id,
    project_name, and a metadata object with type-specific fields.

    Use this to find PM items without knowing exact IDs or navigating the
    project hierarchy.  Supports natural search operators:
    "budget OR forecast", "tax -state", "\"exact phrase\"".

    Args:
        query: Search text. Supports OR, exclusion (-), and quoted phrases.
        entity_type: Optional filter — "project", "task", or "comment".
            Omit to search all entity types at once.
        project_id: Optional — scope results to a single project.
        limit: Maximum number of results (default 20, max 100).
    """


@_mcp_tool('pm_get_entity')
async def get_pm_entity(entity_type: str, entity_id: str) -> str:
    """Fetch a focused, human-readable view of a single PM entity.

    Supported entity_type values:

    - "project" — returns name, description, archive/lock status, sections,
      members (name + email + role), custom field definitions, and task count.

    - "task" — returns name, description, task number, project name, section
      name, due date, approval status, resolved custom fields as readable
      key-value pairs (e.g. {"Assignee": "Jane Smith", "Priority": "High"}),
      linked files, comment count, and timestamps.

    - "comment" — returns full comment text, author name, resolved status,
      parent task and project names, and all reply threads with authors.

    - "task_comments" — pass a task ID as entity_id to get ALL top-level
      comments for that task with author names, timestamps, resolved status,
      and reply counts.

    Args:
        entity_type: One of "project", "task", "comment", "task_comments".
        entity_id: The ID of the entity (or task ID when type is
            "task_comments").
    """


# ── RAG Retrieval ───────────────────────────────────────────────────────


def _retrieval_tool(collection: str):
    """Register an MCP tool that searches a specific RAG collection.

    The decorated function only needs a docstring — the body is never
    executed.  The wrapper calls ``core_api.retrieve`` with the fixed
    *collection* name and the caller-supplied arguments.

    ``organization_id`` is NOT exposed to the agent — core-api resolves
    the correct org from the agent task's scoped auth token.  Exposing it
    previously caused the model to hallucinate org IDs and issue redundant
    retrieval calls.
    """

    def decorator(fn):
        @functools.wraps(fn)
        async def wrapper(query: str, top_k: int | None = None) -> str:
            try:
                result = await core_api.retrieve(
                    collection, query, '_server_injected', top_k
                )
            except CoreAPIError as exc:
                raise ToolError(str(exc)) from exc
            return _fmt(result)

        return mcp.tool()(wrapper)

    return decorator


@_retrieval_tool('internal')
async def retrieve_internal(query: str, top_k: int | None = None) -> str:
    """Search the internal TaxDocuments collection for client-uploaded
    documents — tax returns, workpapers, schedules, and correspondence.

    Use this when you need to look up content inside a client's
    documents — e.g. "What was ABC Corp's CT apportionment factor in
    2023?" or "What schedules support the depreciation deduction on
    ABC's 1120-S?" Do NOT mix regulatory concepts into internal queries;
    use retrieve_external for tax research instead.

    Returns { query, chunks, metadata }. Each chunk includes chunk_id,
    document_id, content, score, page_number, section_header, doc_type,
    tax_year, entity_name, jurisdiction, original_filename, filer_code,
    binder_code, document_number, document_category, and other metadata.

    The metadata field includes useful signals: query_type, num_candidates,
    num_reranked, relaxation_level_used (> 0 means original filters matched
    nothing and constraints were dropped), broadening_triggered, and
    entity_resolved.

    Args:
        query: Natural-language question to search for.
        top_k: Number of chunks to return (optional). Omit to use the
            worker's default of 5 for all query types.
    """


@_retrieval_tool('external')
async def retrieve_external(query: str, top_k: int | None = None) -> str:
    """Search the external TaxLibrary collection for tax regulations,
    IRC guidance, state conformity rules, and other reference materials.

    Use this when you need regulatory or procedural knowledge — e.g.
    "Does Connecticut conform to federal bonus depreciation?" or "What
    are the IRC requirements for S-corp built-in gains?" Do NOT mix
    entity-specific terms into external queries; use retrieve_internal
    for client document lookups instead.

    Returns { query, chunks, metadata }. Each chunk includes chunk_id,
    document_id, content, score, page_number, section_header, doc_type,
    tax_year, jurisdiction, and other indexing metadata.

    Args:
        query: Natural-language question to search for.
        top_k: Number of chunks to return (optional).
    """
