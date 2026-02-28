import { Response } from 'express';

import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { knock } from '@/lib/knock';
import { ServiceAuthRequest } from '@/types';

export class UserController {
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

        // Keep Knock user identity in sync on every login (fire-and-forget)
        knock.users
            .update(user.clerkId, {
                name:
                    [user.firstName, user.lastName].filter(Boolean).join(' ') ||
                    user.email,
                email: user.email,
            })
            .catch((err: unknown) =>
                console.error('Knock identify error:', err),
            );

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

        // Keep Knock user identity in sync (fire-and-forget)
        knock.users
            .update(req.clerkUserId, {
                name: [user.firstName, user.lastName].filter(Boolean).join(' '),
            })
            .catch((err: unknown) =>
                console.error('Knock identify error:', err),
            );

        return ResponseUtil.success(res, user);
    }

    /**
     * Complete onboarding
     * POST /api/v1/users/me/complete-onboarding
     */
    static async completeOnboarding(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { email, firstName, lastName, organizationName } = req.body;

            if (!email || !organizationName) {
                return ResponseUtil.error(
                    res,
                    'email and organizationName are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await UserService.completeOnboarding({
                clerkId: req.clerkUserId,
                email,
                firstName,
                lastName,
                organizationName,
            });

            return ResponseUtil.success(res, user);
        }
        catch (error: any) {
            console.error(
                '[completeOnboarding] Error:',
                error?.message,
                error?.code,
                error?.meta,
            );
            if (error.message === 'User not found') {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            return ResponseUtil.error(
                res,
                error?.message ||
                    'An error occurred while completing onboarding',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Join an existing organization
     * POST /api/v1/users/me/join-organization
     */
    static async joinOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { email, firstName, lastName, organizationId } = req.body;

            if (!email || !organizationId) {
                return ResponseUtil.error(
                    res,
                    'email and organizationId are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await UserService.joinOrganization({
                clerkId: req.clerkUserId,
                email,
                firstName,
                lastName,
                organizationId,
            });

            return ResponseUtil.success(res, user);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to join organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Abandon onboarding - marks user as inactive and deletes organization
     * POST /api/v1/users/me/abandon-onboarding
     */
    static async abandonOnboarding(req: ServiceAuthRequest, res: Response) {
        try {
            const clerkId = req.clerkUserId;

            if (!clerkId) {
                return ResponseUtil.error(
                    res,
                    'Authentication required',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const result = await UserService.abandonUserOnboarding(clerkId);

            return ResponseUtil.success(res, result, 200);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to abandon onboarding: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
