"""
S3 service for file operations.

Handles S3 operations like deleting files after processing.
"""
from typing import List, Optional

import aioboto3
import structlog

from app.core.config import settings

logger = structlog.get_logger()


class S3ServiceError(Exception):
    """Base exception for S3 service errors."""


class S3Service:
    """
    Service for S3 file operations.
    Uses aioboto3 for async operations.
    """

    def __init__(self):
        """Initialize S3 service."""
        self.s3_session = aioboto3.Session(
            aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
            aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
            region_name=settings.AWS_REGION,
        )

    async def delete_file(self, bucket: str, key: str) -> bool:
        """
        Delete a single file from S3.

        Args:
            bucket: S3 bucket name
            key: S3 object key

        Returns:
            True if successful, False otherwise
        """
        try:
            async with self.s3_session.client('s3') as s3:
                await s3.delete_object(
                    Bucket=bucket,
                    Key=key,
                )

        except Exception as e:
            logger.exception(
                's3_delete_error',
                bucket=bucket,
                key=key,
                error=str(e),
            )
            return False
        else:
            logger.info(
                's3_file_deleted',
                bucket=bucket,
                key=key,
            )
            return True

    async def delete_files(self, bucket: str, keys: List[str]) -> dict:
        """
        Delete multiple files from S3 in batch.

        Args:
            bucket: S3 bucket name
            keys: List of S3 object keys to delete

        Returns:
            Dictionary with deletion results:
            - deleted: Number of successfully deleted files
            - failed: Number of failed deletions
            - errors: List of error messages
        """
        if not keys:
            return {'deleted': 0, 'failed': 0, 'errors': []}

        deleted_count = 0
        failed_count = 0
        errors = []

        try:
            async with self.s3_session.client('s3') as s3:
                # S3 batch delete supports up to 1000 objects per request
                # For simplicity, we'll delete one at a time for better error handling
                for key in keys:
                    try:
                        await s3.delete_object(
                            Bucket=bucket,
                            Key=key,
                        )
                        deleted_count += 1
                        logger.info(
                            's3_file_deleted',
                            bucket=bucket,
                            key=key,
                        )
                    except Exception as e:
                        failed_count += 1
                        error_msg = f'Failed to delete {key}: {e!s}'
                        errors.append(error_msg)
                        logger.exception(
                            's3_delete_error',
                            bucket=bucket,
                            key=key,
                            error=str(e),
                        )

        except Exception as e:
            error_msg = f'S3 batch delete error: {e!s}'
            errors.append(error_msg)
            logger.exception('s3_batch_delete_error', bucket=bucket, error=str(e))

        return {
            'deleted': deleted_count,
            'failed': failed_count,
            'errors': errors,
        }

    async def file_exists(self, bucket: str, key: str) -> bool:
        """
        Check if a file exists in S3.

        Args:
            bucket: S3 bucket name
            key: S3 object key

        Returns:
            True if file exists, False otherwise
        """
        try:
            async with self.s3_session.client('s3') as s3:
                await s3.head_object(
                    Bucket=bucket,
                    Key=key,
                )

        except Exception:
            # head_object raises exception if object doesn't exist
            return False
        else:
            return True

    async def get_file_metadata(self, bucket: str, key: str) -> Optional[dict]:
        """
        Get metadata for an S3 file.

        Args:
            bucket: S3 bucket name
            key: S3 object key

        Returns:
            Dictionary with file metadata or None if file doesn't exist
        """
        try:
            async with self.s3_session.client('s3') as s3:
                response = await s3.head_object(
                    Bucket=bucket,
                    Key=key,
                )

            return {
                'size': response.get('ContentLength'),
                'last_modified': response.get('LastModified'),
                'content_type': response.get('ContentType'),
                'etag': response.get('ETag'),
                'metadata': response.get('Metadata', {}),
            }

        except Exception as e:
            logger.warning(
                's3_get_metadata_error',
                bucket=bucket,
                key=key,
                error=str(e),
            )
            return None
