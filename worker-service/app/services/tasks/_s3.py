"""S3 signed URL helpers for cross-instance file transfer via Core API."""

from pathlib import Path

import httpx
import structlog

from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_utils import download_document
from app.services.core_api_client import get_core_api_client

logger = structlog.get_logger()


async def _get_signed_download_url(document_key: str) -> str:
    """Request a fresh signed download URL from Core API."""
    core_api_client = get_core_api_client()
    response = await core_api_client.post(
        endpoint='/api/v1/internal/signed-url/download',
        data={'key': document_key},
    )
    if not response.get('success'):
        raise CoreAPIError(
            message=f'Failed to get signed download URL for {document_key}',
            response=response,
        )
    url = response.get('data', {}).get('downloadUrl')
    if not url:
        raise CoreAPIError(
            message=f'No downloadUrl in response for {document_key}',
            response=response,
        )
    return url


async def _get_signed_upload_url(
    key: str, content_type: str = 'application/pdf'
) -> str:
    """Request a signed upload URL from Core API."""
    core_api_client = get_core_api_client()
    response = await core_api_client.post(
        endpoint='/api/v1/internal/signed-url/upload',
        data={'key': key, 'contentType': content_type},
    )
    if not response.get('success'):
        raise CoreAPIError(
            message=f'Failed to get signed upload URL for {key}',
            response=response,
        )
    url = response.get('data', {}).get('uploadUrl')
    if not url:
        raise CoreAPIError(
            message=f'No uploadUrl in response for {key}',
            response=response,
        )
    return url


async def _delete_s3_batch_keys(keys: list[str]) -> None:
    """Delete temporary batch files from S3 via Core API. Non-critical."""
    if not keys:
        return
    try:
        core_api_client = get_core_api_client()
        await core_api_client.post(
            endpoint='/api/v1/internal/signed-url/delete-batch',
            data={'keys': keys},
        )
        logger.info('batch_s3_keys_deleted', count=len(keys))
    except Exception as e:
        logger.warning('batch_s3_keys_delete_failed', keys=keys, error=str(e))


async def _upload_file_to_s3(
    file_path: str,
    upload_url: str,
    content_type: str = 'application/pdf',
) -> None:
    """Upload a local file to S3 using a pre-signed upload URL."""
    with Path(file_path).open('rb') as f:
        content = f.read()

    async with httpx.AsyncClient() as client:
        response = await client.put(
            upload_url,
            content=content,
            headers={'Content-Type': content_type},
            timeout=300.0,
        )
        response.raise_for_status()


async def _download_via_signed_url(
    document_key: str, filename: str | None = None
) -> str:
    """Get a signed download URL and download the document.

    Returns:
        Path to the downloaded temporary file
    """
    download_url = await _get_signed_download_url(document_key)
    return await download_document(download_url, filename or document_key)


async def _upload_batches_to_s3(batch_paths: list[str], batch_prefix: str) -> list[str]:
    """Upload multiple batch files to S3 via signed upload URLs.

    Returns:
        List of S3 keys for the uploaded batches
    """
    batch_s3_keys = []
    for idx, local_path in enumerate(batch_paths):
        batch_s3_key = f'{batch_prefix}/batch_{idx}.pdf'
        batch_s3_keys.append(batch_s3_key)

        upload_url = await _get_signed_upload_url(batch_s3_key)
        await _upload_file_to_s3(local_path, upload_url)

        logger.info(
            'batch_uploaded_to_s3',
            batch_index=idx,
            s3_key=batch_s3_key,
        )
    return batch_s3_keys
