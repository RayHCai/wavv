"""Shared utilities for document processing."""

import os
import tempfile
from pathlib import Path

import httpx
import structlog

logger = structlog.get_logger()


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
            if Path(temp_file_path).exists():
                Path(temp_file_path).unlink()
            raise
        else:
            logger.info('document_downloaded', file_path=temp_file_path)
            return temp_file_path
