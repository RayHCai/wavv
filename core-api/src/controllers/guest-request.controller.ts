import { Response } from 'express';
import { GuestRequestStatus } from '@prisma/client';

import { GuestRequestService } from '@/services/guest-request.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { requireUser, handleControllerError } from '@/utils/controller-helpers';

export class GuestRequestController {
    /**
     * Create a guest access request
     * POST /api/v1/guest-requests
     */
    static async createGuestRequest(req: ServiceAuthRequest, res: Response) {
        const { email, firstName, lastName, projectId, note, expiresAt } =
            req.body;

        if (!email || typeof email !== 'string' || !email.includes('@')) {
            return ResponseUtil.error(
                res,
                'Valid email is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (!projectId) {
            return ResponseUtil.error(
                res,
                'Project ID is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'create guest request');
        }
    }

    /**
     * List guest requests for the organization
     * GET /api/v1/guest-requests
     */
    static async getGuestRequests(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                ErrorCode.UNAUTHORIZED,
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
            return handleControllerError(res, error, 'get guest requests');
        }
    }

    /**
     * Get a single guest request
     * GET /api/v1/guest-requests/:id
     */
    static async getGuestRequest(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const guestRequest =
                await GuestRequestService.getGuestRequestById(id);
            if (!guestRequest) {
                return ResponseUtil.error(
                    res,
                    'Guest request not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            return ResponseUtil.success(res, guestRequest);
        }
        catch (error) {
            return handleControllerError(res, error, 'get guest request');
        }
    }

    /**
     * Approve a guest request (admin only)
     * PATCH /api/v1/guest-requests/:id/approve
     */
    static async approveGuestRequest(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            return handleControllerError(res, error, 'approve guest request');
        }
    }

    /**
     * Reject a guest request (admin only)
     * PATCH /api/v1/guest-requests/:id/reject
     */
    static async rejectGuestRequest(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            return handleControllerError(res, error, 'reject guest request');
        }
    }
}
