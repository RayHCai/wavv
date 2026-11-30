"""Document metadata extraction Celery task."""

from typing import Any

import structlog

from app.services.business_logic.document_utils import (
    cleanup_temp_file,
    load_docling_json,
)
from app.services.celery_app import celery_app
from app.services.langfuse_client import document_trace
from app.services.tasks._helpers import run_async
from app.services.tasks._s3 import _download_via_signed_url

logger = structlog.get_logger()


@celery_app.task(
    bind=True,
    name='tasks.document_metadata',
    max_retries=3,
    default_retry_delay=60,
)
def document_metadata_task(
    self,
    document_id: str,
    document_key: str,
    document_url: str,  # noqa: ARG001 — kept for Celery kwargs contract
    organization_id: str,
    parent_job_id: str | None = None,  # noqa: ARG001 — kept for Celery kwargs contract
    child_job_id: str | None = None,  # noqa: ARG001 — kept for Celery kwargs contract
    filename: str | None = None,
    original_filename: str | None = None,  # noqa: ARG001 — kept for Celery kwargs contract
    source: str | None = None,
) -> dict[str, Any]:
    """Extract metadata from a document via three-stage pipeline."""
    from dataclasses import asdict

    from app.services.business_logic.document_metadata_pipeline import (
        extract_document_metadata_pipeline,
    )

    logger.info(
        'document_metadata_task_started',
        document_id=document_id,
        document_key=document_key,
        organization_id=organization_id,
        filename=filename,
        source=source,
    )

    with document_trace(
        source,
        document_id=document_id,
        organization_id=organization_id,
        document_key=document_key,
        filename=filename,
    ):
        temp_file_path = None
        try:
            temp_file_path = run_async(_download_via_signed_url(document_key))
            docling_json = load_docling_json(temp_file_path)

            result = run_async(
                extract_document_metadata_pipeline(
                    docling_json=docling_json,
                    document_id=document_id,
                    document_key=document_key,
                    filename=filename,
                    source=source,
                )
            )

            logger.info(
                'document_metadata_extraction_complete',
                document_id=document_id,
                document_key=document_key,
                metadata=asdict(result),
            )

        except Exception as exc:
            logger.exception(
                'document_metadata_task_failed',
                document_id=document_id,
                document_key=document_key,
                error=str(exc),
            )
            raise self.retry(exc=exc) from exc

        else:
            return {
                'success': True,
                'document_id': document_id,
                'document_key': document_key,
                'message': 'Document metadata extraction completed',
            }

        finally:
            cleanup_temp_file(temp_file_path, 'metadata_extraction')
