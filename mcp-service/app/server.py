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
        'documents and OCR text. Use project and task tools to manage '
        'project-management workflows (listing, viewing, and updating projects '
        'and tasks).'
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


@_mcp_tool()
async def agent_upload_document(
    filename: str,
    mime_type: str = 'application/octet-stream',
    filesize: int = 0,
) -> str:
    """Request a signed S3 upload URL to create an agent output document.

    Call this to obtain a pre-signed URL that allows uploading a file as the
    agent's output document for the current task. Each agent task can produce
    at most one output document. After uploading the file to the returned URL
    via HTTP PUT, call agent_confirm_upload to finalize the document.

    Returns { documentId, uploadUrl, s3Key }. The uploadUrl expires in 1 hour.

    Args:
        filename: Display name for the document (e.g. 'analysis.xlsx').
        mime_type: MIME type of the file (default application/octet-stream).
        filesize: File size in bytes (informational, used for metadata).
    """


@_mcp_tool()
async def agent_confirm_upload(
    document_id: str,
    filesize: int | None = None,
    mime_type: str | None = None,
    file_hash: str | None = None,
) -> str:
    """Confirm that an agent output document has been uploaded to S3.

    Call this after successfully uploading the file to the signed URL
    obtained from agent_upload_document. This transitions the document
    from UPLOADING to READY status.

    Args:
        document_id: The document ID returned by agent_upload_document.
        filesize: Actual file size in bytes (updates the record).
        mime_type: Actual MIME type (updates the record if provided).
        file_hash: SHA-256 hash of the file contents (updates the record).
    """


# ── Project Management Tools ────────────────────────────────────────────


@_mcp_tool('get_projects')
async def list_projects(workspace_id: str) -> str:
    """List all projects in a workspace. Returns project IDs, names, and summary
    info. Use this to discover available projects before drilling into tasks."""


@_mcp_tool()
async def get_project(project_id: str) -> str:
    """Get full details for a project, including its name, description, members,
    and configuration."""


# ── Task Management Tools ───────────────────────────────────────────────


@_mcp_tool('get_tasks')
async def list_tasks(project_id: str) -> str:
    """List all tasks in a project. Returns task IDs, titles, statuses, and
    assignees. Use this to get an overview of work items in a project."""


@_mcp_tool()
async def get_task(project_id: str, task_id: str) -> str:
    """Get full details for a task, including its title, description, status,
    assignee, due date, and linked documents."""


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
            worker's per-query-type default (50 for document_discovery,
            20 for exact_lookup, HYBRID_SEARCH_TOP_K otherwise).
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


@_retrieval_tool('pm')
async def retrieve_pm(query: str, top_k: int | None = None) -> str:
    """Search the ProjectManagement collection for **projects, tasks,
    comments, and assignments** tracked in the platform's project
    management system (e.g. Asana, Monday, or similar).

    ONLY use this tool when the query is specifically about one of:
      ✓ Tasks — status, assignees, due dates, descriptions, sections
      ✓ Projects — names, timelines, approval status
      ✓ Comments — discussion threads on tasks or projects
      ✓ Assignments — who is assigned to what, workload

    DO NOT use this tool for:
      ✗ Financial data, balances, transactions, invoices, or payments
      ✗ Tax returns, filings, compliance, or regulatory questions
      ✗ Client/account information, entity details, or org settings
      ✗ Documents, policies, memos, or general knowledge questions

    Example in-scope queries:
      • "What tasks are assigned to John?"
      • "Show open tasks in the Q4 close project"
      • "Find comments on the federal return project"
    Example out-of-scope queries (use retrieve_internal instead):
      • "Why was the deferred balance removed?"
      • "What is the client's EIN?"
      • "Show the depreciation schedule"

    Returns { query, items, metadata }. Each item includes entity_id,
    entity_type ('project'|'task'|'comment'), content, score,
    project_id, project_name, task_id, task_name, task_number,
    section_name, approval_status, due_date, created_by,
    created_by_name, assignees, is_resolved, created_at, and
    updated_at.

    Args:
        query: Natural-language question about tasks, projects,
            comments, or assignments.
        top_k: Number of items to return (optional, default 10).
    """
