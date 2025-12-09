import { Response } from 'express';

import { SharePointService } from '@/services/sharepoint.service';
import { UserService } from '@/services/user.service';
import { SQSService } from '@/services/sqs.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

export class SharePointController {
    /**
     * Get all SharePoint sites the user has access to
     * GET /api/v1/sharepoint/sites
     */
    static async getSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Fetch SharePoint sites
            const sitesResponse = await SharePointService.getUserSites(user.id);

            return ResponseUtil.success(res, sitesResponse);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Save user's selected SharePoint sites
     * POST /api/v1/sharepoint/sites/selected
     */
    static async saveSelectedSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Validate request body
            const { sites } = req.body;

            if (!Array.isArray(sites)) {
                return ResponseUtil.error(
                    res,
                    'Invalid request: sites must be an array',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Validate each site has required fields
            for (const site of sites) {
                if (!site.id || !site.name || !site.webUrl) {
                    return ResponseUtil.error(
                        res,
                        'Each site must have id, name, and webUrl',
                        400,
                        'INVALID_REQUEST',
                    );
                }
            }

            // Save user's selected sites
            const savedSites = await UserService.saveSelectedSites(
                user.id,
                sites,
            );

            return ResponseUtil.success(res, { selectedSites: savedSites });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to save selected SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get selected SharePoint sites for the current user
     * GET /api/v1/sharepoint/sites/selected
     */
    static async getSelectedSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Get selected sites
            const selectedSites = await UserService.getSelectedSites(user.id);

            return ResponseUtil.success(res, { selectedSites });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch selected SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update SharePoint site status to COMPLETED
     * POST /api/v1/sharepoint/sites/status/completed
     */
    static async markSiteCompleted(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Validate request body
            const { siteId, siteIds } = req.body;

            if (!siteId && (!siteIds || !Array.isArray(siteIds))) {
                return ResponseUtil.error(
                    res,
                    'Either siteId or siteIds array is required',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Update status to COMPLETED
            if (siteId) {
                await UserService.updateSharePointSiteStatus(
                    siteId,
                    user.id,
                    'COMPLETED',
                );
            }
            else {
                await UserService.updateMultipleSharePointSiteStatus(
                    siteIds,
                    user.id,
                    'COMPLETED',
                );
            }

            return ResponseUtil.success(res, {
                message: 'Site(s) marked as completed successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to mark site as completed: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update SharePoint site status to FAILED
     * POST /api/v1/sharepoint/sites/status/failed
     */
    static async markSiteFailed(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Validate request body
            const { siteId, siteIds } = req.body;

            if (!siteId && (!siteIds || !Array.isArray(siteIds))) {
                return ResponseUtil.error(
                    res,
                    'Either siteId or siteIds array is required',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Update status to FAILED
            if (siteId) {
                await UserService.updateSharePointSiteStatus(
                    siteId,
                    user.id,
                    'FAILED',
                );
            }
            else {
                await UserService.updateMultipleSharePointSiteStatus(
                    siteIds,
                    user.id,
                    'FAILED',
                );
            }

            return ResponseUtil.success(res, {
                message: 'Site(s) marked as failed successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to mark site as failed: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Handle document processing status from worker service
     * POST /api/v1/sharepoint/documents/processing-status
     */
    static async handleDocumentProcessingStatus(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            // Validate request body
            const {
                task_id,
                document_key,
                source,
                status,
                chunks_created,
                processing_duration_seconds,
            } = req.body;

            // Validate required fields
            if (!task_id || !document_key || !status) {
                return ResponseUtil.error(
                    res,
                    'Missing required fields: task_id, document_key, and status are required',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Validate status value
            if (status !== 'success' && status !== 'failed') {
                return ResponseUtil.error(
                    res,
                    'Invalid status value. Must be "success" or "failed"',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Log the incoming processing status
            logger.info('Received document processing status from worker', {
                task_id,
                document_key,
                status,
                chunks_created,
                processing_duration_seconds,
            });

            // Publish message to worker SQS queue
            const messageId = await SQSService.publishMessage({
                messageType: 'SHAREPOINT_DOCUMENT_PROCESSING_STATUS',
                data: {
                    task_id,
                    document_key,
                    source: source || 'sharepoint',
                    status,
                    chunks_created: chunks_created || 0,
                    processing_duration_seconds:
                        processing_duration_seconds || 0,
                },
                queueUrl: config.aws.sqs.workerQueueUrl,
            });

            logger.info('Published processing status to worker queue', {
                messageId,
                task_id,
                status,
            });

            return ResponseUtil.success(res, {
                message: 'Processing status received and forwarded to worker',
                messageId,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to handle document processing status', error);
            return ResponseUtil.error(
                res,
                `Failed to process document status: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
