"""WAVV MCP Server — exposes core-api operations as MCP tools for agents."""

import json

from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

from app.core_api_client import core_api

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
        allowed_hosts=[
            '127.0.0.1:*',
            'localhost:*',
            '[::1]:*',
            'host.docker.internal:*',
        ],
    ),
)


# ── Helpers ─────────────────────────────────────────────────────────────


def _fmt(data: dict) -> str:
    """Return pretty-printed JSON for tool responses."""
    return json.dumps(data, indent=2, default=str)


# ── Document Tools ──────────────────────────────────────────────────────


@mcp.tool()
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
    result = await core_api.get_document(document_id)
    return _fmt(result)


@mcp.tool()
async def get_document_download_url(document_id: str) -> str:
    """Get a pre-signed S3 URL to download the original (raw) document file.

    Use this when you need the unmodified source file — e.g. a PDF, image,
    or office document — rather than its extracted text. For text content,
    prefer get_document_ocr_download_url instead.

    Returns { signedS3Url, expiresIn, documentId, filename, originalName,
    mimeType }. The URL is valid for 1 hour (expiresIn is fixed at 3600
    and cannot be customized on this endpoint).

    Fails if the document has no underlying S3 file, if it does not exist,
    or if it belongs to a different organization than the caller.
    """
    result = await core_api.get_document_download_url(document_id)
    return _fmt(result)


@mcp.tool()
async def get_ocr_download_url(s3_key: str, expires_in: int = 3600) -> str:
    """Resolve an OCR S3 key back to its document and get a download URL
    for the OCR-extracted text file.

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
    result = await core_api.get_ocr_download_url(s3_key, expires_in)
    return _fmt(result)


@mcp.tool()
async def get_document_ocr_download_url(document_id: str) -> str:
    """Get a pre-signed S3 URL to download a document's OCR-extracted text
    by document ID.

    This is the preferred way to read a document's textual content: fetch
    the URL, then download it to obtain the plain-text OCR output. Use
    get_document_download_url instead only when you specifically need the
    original (binary) file.

    Returns { signedS3Url, expiresIn, documentId, filename, originalName }.
    The URL is valid for 1 hour (expiresIn is fixed at 3600).

    Fails if OCR has not yet been produced for the document (no ocrS3Key),
    if the document does not exist, or if it belongs to a different
    organization than the caller. If OCR is unavailable, you can still
    retrieve the raw file with get_document_download_url.
    """
    result = await core_api.get_document_ocr_download_url(document_id)
    return _fmt(result)


# ── Project Management Tools ────────────────────────────────────────────


@mcp.tool()
async def list_projects(workspace_id: str) -> str:
    """List all projects in a workspace. Returns project IDs, names, and summary
    info. Use this to discover available projects before drilling into tasks."""
    result = await core_api.get_projects(workspace_id)
    return _fmt(result)


@mcp.tool()
async def get_project(project_id: str) -> str:
    """Get full details for a project, including its name, description, members,
    and configuration."""
    result = await core_api.get_project(project_id)
    return _fmt(result)


# ── Task Management Tools ───────────────────────────────────────────────


@mcp.tool()
async def list_tasks(project_id: str) -> str:
    """List all tasks in a project. Returns task IDs, titles, statuses, and
    assignees. Use this to get an overview of work items in a project."""
    result = await core_api.get_tasks(project_id)
    return _fmt(result)


@mcp.tool()
async def get_task(project_id: str, task_id: str) -> str:
    """Get full details for a task, including its title, description, status,
    assignee, due date, and linked documents."""
    result = await core_api.get_task(project_id, task_id)
    return _fmt(result)
