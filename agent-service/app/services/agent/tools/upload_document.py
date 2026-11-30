"""Upload a workspace file as an agent output document.

The tool orchestrates the full flow:
1. Requests a signed upload URL from core-api
2. PUTs the file to S3
3. Confirms the upload with core-api (UPLOADING → READY)

One document maximum per agent task (enforced by core-api).
"""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path
from typing import Any

from app.services.agent.core_api_client import get_core_api_client

logger = logging.getLogger(__name__)

TOOL_SCHEMA: dict = {
    'name': 'upload_document',
    'description': (
        'Upload a file from the workspace as the agent output document. '
        'Only one document can be uploaded per agent task. The file must '
        'exist in the workspace directory. Returns the document ID and '
        'status on success.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['path'],
        'properties': {
            'path': {
                'type': 'string',
                'description': (
                    'Absolute path to the file in the workspace to upload.'
                ),
            },
            'filename': {
                'type': 'string',
                'description': (
                    'Display filename for the uploaded document. '
                    'If omitted, derived from the file path.'
                ),
            },
            'mime_type': {
                'type': 'string',
                'description': (
                    'MIME type of the file. If omitted, defaults to '
                    'application/octet-stream.'
                ),
            },
        },
    },
}


def upload_document(
    path: str,
    agent_task_id: str,
    auth_token: str,
    filename: str | None = None,
    mime_type: str | None = None,
) -> dict[str, Any]:
    """Upload a workspace file as the agent's output document.

    Parameters
    ----------
    path:
        Absolute path to the file to upload.
    agent_task_id:
        The agent task ID (for logging).
    auth_token:
        The scoped auth token for core-api calls.
    filename:
        Display name for the document.  Defaults to file basename.
    mime_type:
        MIME type.  Defaults to ``application/octet-stream``.

    Returns
    -------
    dict
        ``document_id``, ``filename``, ``size_bytes``, ``status``
        on success; ``error`` key on failure.
    """
    file_path = Path(path)
    if not file_path.exists():
        return {'error': f'File not found: {path}'}
    if not file_path.is_file():
        return {'error': f'Path is not a file: {path}'}

    resolved_filename = filename or file_path.name
    resolved_mime = mime_type or 'application/octet-stream'
    file_size = file_path.stat().st_size

    core_api = get_core_api_client()

    # Step 1: Request upload URL from core-api
    upload_info = core_api.request_document_upload(
        auth_token=auth_token,
        filename=resolved_filename,
        mime_type=resolved_mime,
        filesize=file_size,
    )
    if not upload_info or 'uploadUrl' not in upload_info:
        logger.warning(
            'upload_document: failed to obtain upload URL | task=%s',
            agent_task_id,
        )
        return {'error': 'Failed to obtain upload URL from core-api'}

    document_id = upload_info['documentId']
    upload_url = upload_info['uploadUrl']

    logger.info(
        'upload_document: obtained URL | task=%s doc=%s',
        agent_task_id,
        document_id,
    )

    # Step 2: PUT file to S3
    s3_ok = core_api.upload_file_to_s3(
        upload_url=upload_url,
        file_path=str(file_path),
        content_type=resolved_mime,
    )
    if not s3_ok:
        return {
            'error': 'Failed to upload file to S3',
            'document_id': document_id,
        }

    # Step 3: Compute hash and confirm upload
    file_hash = hashlib.sha256(file_path.read_bytes()).hexdigest()

    confirmed = core_api.confirm_document_upload(
        auth_token=auth_token,
        document_id=document_id,
        filesize=file_size,
        mime_type=resolved_mime,
        file_hash=file_hash,
    )

    status = 'ready' if confirmed else 'upload_complete_confirm_failed'

    logger.info(
        'upload_document: completed | task=%s doc=%s status=%s',
        agent_task_id,
        document_id,
        status,
    )

    return {
        'document_id': document_id,
        'filename': resolved_filename,
        'size_bytes': file_size,
        'status': status,
    }
