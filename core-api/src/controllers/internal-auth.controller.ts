import { Request, Response } from 'express';

import { SharePointService } from '@/services/sharepoint.service';

import { ResponseUtil } from '@/utils/response';
import { ErrorCode } from '@/types';
import { logger } from '@/utils/logger';

export class InternalAuthController {
    /**
     * Exchange refresh token for access token
     * POST /api/v1/internal/auth/sharepoint-token
     *
     * This endpoint is designed to be called by internal services only.
     * It requires service authentication via the SERVICE_SECRET bearer token.
     *
     * Request body:
     * {
     *   "userId": "user_123"
     * }
     *
     * Response:
     * {
     *   "success": true,
     *   "data": {
     *     "accessToken": "eyJ...",
     *     "expiresIn": 3600
     *   }
     * }
     */
    static async getSharePointToken(req: Request, res: Response) {
        const { userId } = req.body;

        // Validate request body
        if (!userId) {
            return ResponseUtil.error(
                res,
                'userId is required in request body',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (typeof userId !== 'string') {
            return ResponseUtil.error(
                res,
                'userId must be a string',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            // Get fresh access token from Clerk (which handles refresh automatically)
            const tokenData = await SharePointService.getAccessToken(userId);

            logger.info('Successfully retrieved SharePoint access token', {
                userId,
            });

            return ResponseUtil.success(res, tokenData);
        }
        catch (error: any) {
            // Handle specific error cases
            if (error.message?.includes('User not found')) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            if (error.message?.includes('No SharePoint connection found')) {
                return ResponseUtil.error(
                    res,
                    'No SharePoint connection found for this user',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            // Log and return generic error for other cases
            logger.error('Error retrieving SharePoint token', {
                error,
                userId,
            });

            return ResponseUtil.error(
                res,
                'Failed to retrieve SharePoint access token',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }
}
