"""Shared utilities for document processing."""

import json
import os
import tempfile
from pathlib import Path
from typing import Any

import httpx
import structlog
from docling.document_converter import DocumentConverter

logger = structlog.get_logger()


def cleanup_temp_file(file_path: str | None, file_type: str = 'temp_file') -> None:
    """Safely delete a temporary file if it exists.

    No-op if file_path is None or the file doesn't exist.
    Logs a warning instead of raising on cleanup failure.

    Args:
        file_path: Path to file to delete
        file_type: Label for logging (e.g., 'repaired_pdf', 'batch_file')
    """
    if not file_path:
        return
    try:
        if Path(file_path).exists():
            Path(file_path).unlink()
            logger.info(
                'temp_file_cleaned_up', file_type=file_type, file_path=file_path
            )
    except Exception as e:
        logger.warning(
            'temp_file_cleanup_failed',
            file_type=file_type,
            file_path=file_path,
            error=str(e),
        )


def sanitize_json_nulls(obj: Any) -> Any:
    """Recursively replace None/null values with appropriate defaults.

    This prevents JSON serialization errors when Docling outputs contain null
    values in fields that should be strings.

    Args:
        obj: Object to sanitize (dict, list, or primitive)

    Returns:
        Sanitized object with None values replaced with empty strings
    """
    if isinstance(obj, dict):
        return {k: sanitize_json_nulls(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize_json_nulls(item) for item in obj]
    if obj is None:
        return ''  # Replace None with empty string
    return obj


_converter_cache: dict[str, DocumentConverter] = {}


def _get_converter() -> DocumentConverter:
    """Return a cached DocumentConverter singleton.

    Avoids re-initializing Docling/EasyOCR on every call,
    which is expensive and causes race conditions under concurrency.
    """
    if 'instance' not in _converter_cache:
        _converter_cache['instance'] = DocumentConverter()
    return _converter_cache['instance']


def convert_with_docling(file_path: str) -> dict[str, Any]:
    """Convert a document file using Docling and return sanitized output.

    Creates a DocumentConverter, converts the file, exports to dict,
    and sanitizes null values. This is the common conversion pipeline
    used across batch and single-file processing.

    Args:
        file_path: Path to the document file to convert

    Returns:
        Sanitized Docling output dictionary
    """
    converter = _get_converter()
    result = converter.convert(file_path)
    docling_output = result.document.export_to_dict()
    return sanitize_json_nulls(docling_output)


def load_docling_json(file_path: str) -> dict[str, Any]:
    """Load a Docling JSON document from a file.

    Used by the embedding pipeline to load already-processed Docling
    output from S3 downloads.

    Args:
        file_path: Path to the JSON file

    Returns:
        Parsed Docling JSON dictionary
    """
    with Path(file_path).open(encoding='utf-8') as f:
        return json.load(f)


async def download_document(document_url: str, document_key: str) -> str:
    """Download document from URL and save to temporary file.

    Args:
        document_url: URL to download document from
        document_key: Document identifier used to extract filename

    Returns:
        Path to temporary file
    """
    logger.info('downloading_document', document_url=document_url)

    async with httpx.AsyncClient() as client:
        response = await client.get(document_url, timeout=300.0)
        response.raise_for_status()

        # Save to temporary file
        # Extract just the filename from document_key to avoid path issues
        filename = Path(document_key).name

        # Create a unique temp file with the original extension
        ext = Path(filename).suffix
        temp_fd, temp_file_path = tempfile.mkstemp(suffix=ext, prefix='doc_')

        try:
            with os.fdopen(temp_fd, 'wb') as f:
                f.write(response.content)
        except Exception:
            # Clean up temp file if write fails
            cleanup_temp_file(temp_file_path, 'failed_download')
            raise
        else:
            logger.info('document_downloaded', file_path=temp_file_path)
            return temp_file_path
