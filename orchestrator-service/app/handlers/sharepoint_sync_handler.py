from __future__ import annotations

from typing import Any

import structlog

from app.handlers.protocol import ProcessingResult
from app.schemas.sharepoint import SharePointSyncMessage
from app.services.sharepoint_sync_service import (
    SharePointSyncService,
    TokenFetchError,
)

logger = structlog.get_logger()


def _raise_permanent_error(errors: list[str]) -> None:
    """Raise a ValueError for permanent errors."""
    msg = f'Permanent error: {errors[0]}'
    raise ValueError(msg)


class SharePointSyncHandler:
    """
    Handler for SharePoint sync messages received via SQS.
    Implements the MessageHandlerProtocol.
    """

    async def handle_message(self, message_body: dict[str, Any]) -> ProcessingResult:
        """
        Process SharePoint sync message.

        Args:
            message_body: Parsed JSON body of the SQS message

        Returns:
            ProcessingResult indicating success or failure

        Raises:
            ValueError: For invalid message schema (will cause message deletion)
            Exception: For retryable errors (message left in queue)
        """
        # Parse and validate message

        try:
            # The message has a 'data' wrapper with user info
            message_data = message_body.get('data', message_body)
            sync_message = SharePointSyncMessage(**message_data)
        except Exception as e:
            logger.exception('invalid_sharepoint_sync_message', error=str(e))
            msg = f'Invalid SharePoint sync message: {e!s}'
            raise ValueError(msg) from e

        user_id = sync_message.user.user_id
        clerk_id = sync_message.user.clerk_id
        site_id = sync_message.site_id  # Microsoft SharePoint site ID (for Graph API)
        selected_sharepoint_site_id = (
            sync_message.selected_sharepoint_site_id
        )  # Database UUID (for S3)
        parent_job_id = sync_message.parent_job_id  # Parent ServiceJob ID for tracking

        logger.info(
            'processing_sharepoint_sync',
            user_id=user_id,
            clerk_id=clerk_id,
            site_id=site_id,
            selected_sharepoint_site_id=selected_sharepoint_site_id,
            parent_job_id=parent_job_id,
        )

        # Create service instance
        sync_service = SharePointSyncService()

        try:
            # Perform sync - the service will fetch the token from Core API
            result = await sync_service.sync_user_files(
                user_id=user_id,
                site_id=site_id,  # For Microsoft Graph API calls
                selected_sharepoint_site_id=selected_sharepoint_site_id,  # For S3 paths
                parent_job_id=parent_job_id,  # Parent job ID for child job creation
            )

            # Check if sync succeeded
            if result.success:
                logger.info(
                    'sharepoint_sync_successful',
                    user_id=user_id,
                    files_processed=result.files_processed,
                    files_uploaded=result.files_uploaded,
                    files_skipped=result.files_skipped,
                    duration=result.sync_duration_seconds,
                )
                return ProcessingResult(
                    success=True,
                    message_type='sharepoint_sync',
                    details={
                        'user_id': result.user_id,
                        'files_processed': result.files_processed,
                        'files_uploaded': result.files_uploaded,
                        'files_skipped': result.files_skipped,
                        'duration_seconds': result.sync_duration_seconds,
                    },
                )

            # Sync failed but handled gracefully
            # Check for permanent errors (token fetch failures)
            is_permanent_error = any(
                'token' in error.lower() for error in result.errors
            )

            if is_permanent_error:
                # Delete message - don't retry permanent errors
                logger.warning(
                    'sharepoint_sync_permanent_failure',
                    user_id=user_id,
                    errors=result.errors,
                )
                # Raise ValueError to trigger message deletion
                _raise_permanent_error(result.errors)

            # Retryable error - don't delete message
            logger.error(
                'sharepoint_sync_failed_retryable',
                user_id=user_id,
                errors=result.errors,
            )
            return ProcessingResult(
                success=False,
                message_type='sharepoint_sync',
                error='; '.join(result.errors),
                details={'user_id': result.user_id},
            )

        except TokenFetchError as e:
            # Permanent error - delete message
            logger.exception(
                'sharepoint_sync_token_fetch_failed',
                user_id=user_id,
                error=str(e),
            )
            msg = f'Token fetch failed: {e!s}'
            raise ValueError(msg) from e

        except Exception as e:
            # Unknown error - retry
            logger.exception(
                'sharepoint_sync_handler_error',
                user_id=user_id,
                error=str(e),
            )
            # Re-raise to trigger retry
            raise
