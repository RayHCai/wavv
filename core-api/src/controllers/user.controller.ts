import { Response } from 'express';
import { createClerkClient } from '@clerk/backend';

import { UserService } from '@/services/user.service';
import { SharePointService } from '@/services/sharepoint.service';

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

            // Fetch user data from Clerk with retry logic
            const clerk = createClerkClient({
                secretKey: config.auth.clerkSecretKey,
            });

            let clerkUser;
            let retries = 3;
            let lastError;

            while (retries > 0) {
                try {
                    clerkUser = await clerk.users.getUser(clerkId);
                    break;
                }
                catch (error) {
                    lastError = error;
                    retries--;
                    if (retries > 0) {
                        // Exponential backoff: 100ms, 200ms, 400ms
                        await new Promise((resolve) =>
                            setTimeout(resolve, 100 * Math.pow(2, 3 - retries)),
                        );
                    }
                }
            }

            if (!clerkUser) {
                return ResponseUtil.error(
                    res,
                    `Failed to fetch user from Clerk after retries: ${lastError instanceof Error ? lastError.message : 'Unknown error'}`,
                    503,
                    'CLERK_API_ERROR',
                );
            }

            // Create or retrieve existing user (idempotent, prevents race conditions)
            const user = await UserService.createUser({
                clerkId,
                email: clerkUser.emailAddresses[0]?.emailAddress || '',
                firstName: clerkUser.firstName || undefined,
                lastName: clerkUser.lastName || undefined,
            });

            // Return 200 for idempotent operation (could be create or retrieve)
            return ResponseUtil.success(res, user, 200);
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

        return ResponseUtil.success(res, {
            ...user,
            permissions: req.authContext?.permissions ?? {
                organizations: {},
                projects: {},
            },
        });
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

    /**
     * Trigger SharePoint ingestion for a user
     * POST /api/v1/users/ingest-sharepoint
     */
    static async ingestSharePoint(req: ServiceAuthRequest, res: Response) {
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

            // Fetch user with organization data
            const user = await UserService.findUserByClerkId(clerkId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            if (!user.organization) {
                return ResponseUtil.error(
                    res,
                    'User has no organization',
                    400,
                    'NO_ORGANIZATION',
                );
            }

            // Trigger SharePoint ingestion with organization and user info
            await SharePointService.ingestOrganizationSharePoint(
                user.organization.id,
                {
                    clerkId: user.clerkId,
                    userId: user.id,
                },
            );

            return ResponseUtil.success(res, {
                message: 'SharePoint ingestion triggered successfully',
            });
        }
        catch (error: any) {
            if (error.code === 'P2025') {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            return ResponseUtil.error(
                res,
                'An error occurred while triggering SharePoint ingestion',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
