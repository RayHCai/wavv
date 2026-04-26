from __future__ import annotations

import logging
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECS = 120
MAX_FILE_SIZE = 100 * 1024 * 1024  # 100 MB

_ALLOWED_SCHEMES = {'https', 'http'}

# Cache: document_id (or URL path fallback) → result dict.
_download_cache: dict[str, dict] = {}


class DownloadError(RuntimeError):
    """Raised when a download fails or is rejected."""


# ---------------------------------------------------------------------------
# Download manifest — persistent record of downloaded files
# ---------------------------------------------------------------------------


class DownloadManifestEntry(BaseModel):
    """A single downloaded file entry."""

    document_id: str
    url: str
    path: str
    filename: str
    size_bytes: int
    content_type: str = 'application/octet-stream'


class DownloadManifest(BaseModel):
    """Persistent download manifest — survives across re-plan attempts.

    Created once per task in lifecycle.run_task() and threaded through to
    the executor and download_file() calls.  Tracks what has been downloaded,
    where it lives on disk, and can verify + re-download missing files.
    """

    task_id: str
    workspace_dir: str
    entries: dict[str, DownloadManifestEntry] = Field(default_factory=dict)

    def get(self, cache_key: str) -> DownloadManifestEntry | None:
        return self.entries.get(cache_key)

    def add(self, cache_key: str, entry: DownloadManifestEntry) -> None:
        self.entries[cache_key] = entry

    def verify_downloads(self) -> list[str]:
        """Check that all manifested files exist on disk.

        Returns list of cache_keys for files that are missing and need
        re-download.
        """
        missing: list[str] = []
        for key, entry in self.entries.items():
            if not Path(entry.path).exists():
                missing.append(key)
        return missing

    def to_context_list(self) -> list[dict[str, Any]]:
        """Convert to the format expected by planner's downloaded_files_ctx."""
        return [
            {
                'document_id': e.document_id,
                'path': e.path,
                'filename': e.filename,
                'size_bytes': e.size_bytes,
            }
            for e in self.entries.values()
        ]


# ---------------------------------------------------------------------------
# Cache lookup helper
# ---------------------------------------------------------------------------


def _check_download_cache(
    url: str,
    cache_key: str,
    manifest: DownloadManifest | None,
    filename: str | None,
) -> dict | None:
    """Return a cached download result dict, or None if not cached.

    Checks (in order): manifest primary hit, manifest secondary scan by
    URL/filename, then the module-level in-memory cache.
    """
    parsed = urlparse(url)

    if manifest is not None:
        entry = manifest.get(cache_key)
        if entry is not None and Path(entry.path).exists():
            logger.info('Manifest hit for %s → %s', url[:80], entry.path)
            result = {
                'path': entry.path,
                'filename': entry.filename,
                'size_bytes': entry.size_bytes,
                'content_type': entry.content_type,
            }
            _download_cache[cache_key] = result
            return result

        url_path_component = parsed.path
        derived_filename = filename or (Path(parsed.path).name or 'downloaded_file')
        for _k, e in manifest.entries.items():
            if (
                e.url == url
                or urlparse(e.url).path == url_path_component
                or e.filename == derived_filename
            ) and Path(e.path).exists():
                logger.info(
                    'Manifest secondary hit (url-path/filename) for %s → %s',
                    url[:80],
                    e.path,
                )
                result = {
                    'path': e.path,
                    'filename': e.filename,
                    'size_bytes': e.size_bytes,
                    'content_type': e.content_type,
                }
                _download_cache[cache_key] = result
                return result

    if cache_key in _download_cache:
        cached = _download_cache[cache_key]
        if Path(cached['path']).exists():
            logger.info('Cache hit for %s → %s', url[:80], cached['path'])
            return cached
        del _download_cache[cache_key]

    return None


# ---------------------------------------------------------------------------
# Download function
# ---------------------------------------------------------------------------


def download_file(
    url: str,
    filename: str | None = None,
    document_id: str | None = None,
    manifest: DownloadManifest | None = None,
) -> dict:
    """
    Download a file from *url* and save it to a working directory.

    Results are cached by *document_id* (falling back to the URL path) so the
    same document is never downloaded twice within a single agent run.

    When a *manifest* is provided, files are saved to the manifest's persistent
    workspace directory (instead of an ephemeral tempdir) and the manifest is
    updated with the download metadata.

    Parameters
    ----------
    url:
        The URL to download from (typically a signed S3 URL).
    filename:
        Optional filename to save as. If omitted, derived from the URL path
        or a generated name is used.
    document_id:
        Optional document ID used as the cache key. When omitted the URL
        path is used instead.
    manifest:
        Optional DownloadManifest for persistent file tracking across attempts.

    Returns
    -------
    dict with keys: path, filename, size_bytes, content_type
    """
    parsed = urlparse(url)
    if parsed.scheme not in _ALLOWED_SCHEMES:
        msg = f'URL scheme {parsed.scheme!r} not allowed. Must be one of: {_ALLOWED_SCHEMES}'
        raise DownloadError(msg)

    cache_key = document_id or parsed.path
    cached = _check_download_cache(url, cache_key, manifest, filename)
    if cached is not None:
        return cached

    # Derive filename
    if not filename:
        url_path = Path(parsed.path)
        filename = url_path.name if url_path.name else 'downloaded_file'

    # Use manifest workspace or ephemeral tempdir
    if manifest is not None:
        workdir = Path(manifest.workspace_dir)
        workdir.mkdir(parents=True, exist_ok=True)
    else:
        workdir = Path(tempfile.mkdtemp(prefix='agent_download_'))
    dest = workdir / filename

    try:
        with httpx.stream(
            'GET', url, timeout=DEFAULT_TIMEOUT_SECS, follow_redirects=True
        ) as resp:
            resp.raise_for_status()

            content_type = resp.headers.get('content-type', 'application/octet-stream')
            total = 0

            with dest.open('wb') as f:
                for chunk in resp.iter_bytes(chunk_size=8192):
                    total += len(chunk)
                    if total > MAX_FILE_SIZE:
                        msg = f'File exceeds maximum size of {MAX_FILE_SIZE // (1024 * 1024)} MB'
                        raise DownloadError(msg)
                    f.write(chunk)

    except httpx.HTTPStatusError as exc:
        msg = f'Download failed with HTTP {exc.response.status_code}: {url}'
        raise DownloadError(msg) from exc
    except httpx.HTTPError as exc:
        msg = f'Download failed: {exc}'
        raise DownloadError(msg) from exc

    logger.info('Downloaded %s → %s (%d bytes)', url[:80], dest, total)

    result = {
        'path': str(dest),
        'filename': filename,
        'size_bytes': total,
        'content_type': content_type,
    }
    _download_cache[cache_key] = result

    # Update manifest if provided
    if manifest is not None:
        manifest.add(
            cache_key,
            DownloadManifestEntry(
                document_id=document_id or cache_key,
                url=url,
                path=str(dest),
                filename=filename,
                size_bytes=total,
                content_type=content_type,
            ),
        )

    return result


# Anthropic tool schema

TOOL_SCHEMA: dict = {
    'name': 'download_file',
    'description': (
        'Download a file from a URL (typically a pre-signed S3 download link) '
        'and save it to a local path. Returns the local file path.\n\n'
        'IMPORTANT: This is the ONLY way to download files from signed S3 URLs. '
        'When an MCP tool returns a signedS3Url, you MUST pass that URL to this '
        'tool to actually retrieve the file contents. The MCP tools only generate '
        'the URL — this tool performs the actual download.\n\n'
        'Do NOT use this tool to look up documents by ID — use the appropriate '
        'MCP tools for discovery and URL generation first, then this tool to download.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['url'],
        'properties': {
            'url': {
                'type': 'string',
                'description': 'The URL to download the file from.',
            },
            'filename': {
                'type': 'string',
                'description': 'Optional filename to save as. Derived from URL if omitted.',
            },
            'document_id': {
                'type': 'string',
                'description': 'The document ID for this file. Used to avoid re-downloading the same document across steps.',
            },
        },
    },
}
