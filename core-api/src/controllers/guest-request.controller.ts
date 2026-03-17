import { Response } from 'express';
import { GuestRequestStatus } from '@prisma/client';

import { GuestRequestService } from '@/services/guest-request.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

export class GuestRequestController {
    /**
     * Create a guest access request
     * POST /api/v1/guest-requests
     */
    static async createGuestRequest(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { email, firstName, lastName, projectId, note, expiresAt } =
            req.body;

        if (!email || typeof email !== 'string' || !email.includes('@')) {
            return ResponseUtil.error(
                res,
                'Valid email is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (!projectId) {
            return ResponseUtil.error(
                res,
                'Project ID is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const guestRequest = await GuestRequestService.createGuestRequest({
                email,
                firstName,
                lastName,
                projectId,
                organizationId: user.organizationId,
                requestedById: user.id,
                note,
                expiresAt: expiresAt ? new Date(expiresAt) : undefined,
            });

            return ResponseUtil.success(res, guestRequest, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create guest request', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to create guest request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * List guest requests for the organization
     * GET /api/v1/guest-requests
     */
    static async getGuestRequests(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId || !req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const status = req.query.status as GuestRequestStatus | undefined;

        try {
            const requests = await GuestRequestService.getGuestRequests(
                req.authContext.organizationId,
                status,
            );

            return ResponseUtil.success(res, requests);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get guest requests', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to get guest requests: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get a single guest request
     * GET /api/v1/guest-requests/:id
     */
    static async getGuestRequest(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const guestRequest =
                await GuestRequestService.getGuestRequestById(id);
            if (!guestRequest) {
                return ResponseUtil.error(
                    res,
                    'Guest request not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, guestRequest);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get guest request', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to get guest request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Approve a guest request (admin only)
     * PATCH /api/v1/guest-requests/:id/approve
     */
    static async approveGuestRequest(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const guestRequest = await GuestRequestService.approveGuestRequest(
                id,
                user.id,
            );

            return ResponseUtil.success(res, guestRequest);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('already been processed')
            ) {
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            logger.error('Failed to approve guest request', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to approve guest request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Reject a guest request (admin only)
     * PATCH /api/v1/guest-requests/:id/reject
     */
    static async rejectGuestRequest(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const guestRequest = await GuestRequestService.rejectGuestRequest(
                id,
                user.id,
            );

            return ResponseUtil.success(res, guestRequest);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('already been processed')
            ) {
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            logger.error('Failed to reject guest request', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to reject guest request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
