import { Response } from 'express';

import { SignUpRequestService } from '@/services/signup-request.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';

export class SignUpRequestController {
    /**
     * Create a new sign-up request (public endpoint)
     * POST /api/v1/signup-requests
     */
    static async createRequest(req: ServiceAuthRequest, res: Response) {
        try {
            const { name, email, organization, message } = req.body;

            if (!name || !email || !organization) {
                return ResponseUtil.error(
                    res,
                    'Missing required fields: name, email, organization',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const request = await SignUpRequestService.createRequest({
                name,
                email,
                organization,
                message,
            });

            return ResponseUtil.success(res, request);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create sign-up request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get all sign-up requests (admin only)
     * GET /api/v1/signup-requests
     */
    static async getAllRequests(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        // TODO: Add admin role check here
        // For now, any authenticated user can view requests

        try {
            const requests = await SignUpRequestService.getAllRequests();

            return ResponseUtil.success(res, { requests });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch sign-up requests: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update sign-up request status (admin only)
     * PATCH /api/v1/signup-requests/:id/status
     */
    static async updateRequestStatus(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        // TODO: Add admin role check here

        try {
            const { id } = req.params;
            const { status } = req.body;

            if (
                !status ||
                !['PENDING', 'APPROVED', 'REJECTED'].includes(status)
            ) {
                return ResponseUtil.error(
                    res,
                    'Invalid status. Must be PENDING, APPROVED, or REJECTED',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const request = await SignUpRequestService.updateRequestStatus(
                id,
                status as 'PENDING' | 'APPROVED' | 'REJECTED',
            );

            return ResponseUtil.success(res, request);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update sign-up request: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
