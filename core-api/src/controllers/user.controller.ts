import { Response } from 'express';
import { createClerkClient } from '@clerk/backend';

import { UserService } from '@/services/user.service';

import { ResponseUtil } from '@/utils/response';

import { config } from '@/config/env';
import { ServiceAuthRequest } from '@/types';

export class UserController {
    /**
     * Create a new user
     * POST /api/v1/users
     */
    static async createUser(req: ServiceAuthRequest, res: Response) {
        try {
            const { clerkId } = req.body;

            if (
                !clerkId ||
                typeof clerkId !== 'string' ||
                clerkId.trim() === ''
            ) {
                return ResponseUtil.error(
                    res,
                    'clerkId is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Check if user already exists
            const existingUser = await UserService.findUserByClerkId(clerkId);
            if (existingUser) {
                return ResponseUtil.error(
                    res,
                    'User with this clerkId already exists',
                    409,
                    'USER_ALREADY_EXISTS',
                );
            }

            // Fetch user data from Clerk
            const clerk = createClerkClient({
                secretKey: config.auth.clerkSecretKey,
            });

            const clerkUser = await clerk.users.getUser(clerkId);

            // Create user in database
            const user = await UserService.createUser({
                clerkId,
                email: clerkUser.emailAddresses[0]?.emailAddress || '',
                firstName: clerkUser.firstName || undefined,
                lastName: clerkUser.lastName || undefined,
            });

            return ResponseUtil.success(res, user, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create user: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get current user profile
     * GET /api/v1/users/me
     */
    static async getMe(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const user = await UserService.findUserByClerkId(req.clerkUserId);

        if (!user) {
            return ResponseUtil.error(
                res,
                'User not found. Please create a user account first.',
                404,
                'USER_NOT_FOUND',
            );
        }

        return ResponseUtil.success(res, user);
    }

    /**
     * Update user profile (name)
     * PATCH /api/v1/users/me
     */
    static async updateMe(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { firstName, lastName } = req.body;

        if (!firstName && !lastName) {
            return ResponseUtil.error(
                res,
                'At least firstName or lastName must be provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        const user = await UserService.updateUser(req.clerkUserId, {
            firstName,
            lastName,
        });

        return ResponseUtil.success(res, user);
    }

    /**
     * Mark onboarding as complete
     * POST /api/v1/users/me/complete-onboarding
     */
    static async completeOnboarding(req: ServiceAuthRequest, res: Response) {
        try {
            // Validate authentication
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            // Complete onboarding using orchestration method
            const user = await UserService.completeUserOnboarding(
                req.clerkUserId,
            );

            return ResponseUtil.success(res, user);
        }
        catch (error: any) {
            // Handle specific error cases
            if (error.message === 'User not found') {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            if (error.message === 'No SharePoint sites selected') {
                return ResponseUtil.error(
                    res,
                    'Please select at least one SharePoint site before completing onboarding',
                    400,
                    'NO_SITES_SELECTED',
                );
            }

            if (error.message === 'Invalid clerkId provided') {
                return ResponseUtil.error(
                    res,
                    'Invalid authentication',
                    400,
                    'INVALID_AUTH',
                );
            }

            if (
                error.message ===
                'Onboarding completed but SharePoint ingestion failed to trigger'
            ) {
                // Partial success - onboarding is complete but ingestion failed
                // This should trigger monitoring/alerting
                return ResponseUtil.error(
                    res,
                    'Onboarding completed but data ingestion could not be started. Our team has been notified.',
                    500,
                    'INGESTION_TRIGGER_FAILED',
                );
            }

            // Generic error handling
            return ResponseUtil.error(
                res,
                'An error occurred while completing onboarding',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
