import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ResponseUtil } from '@/utils/response';
import { UserService } from '@/services/user.service';
import { createClerkClient } from '@clerk/backend';
import { config } from '@/config/env';
import { asyncHandler } from '@/utils/asyncHandler';

export class UserController {
    /**
     * Get current user profile
     * GET /api/v1/users/me
     */
    static getMe = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            // Sync user from Clerk to our database
            const clerk = createClerkClient({
                secretKey: config.auth.clerkSecretKey,
            });
            const clerkUser = await clerk.users.getUser(req.clerkUserId);

            await UserService.findOrCreateUser({
                clerkId: req.clerkUserId,
                email: clerkUser.emailAddresses[0]?.emailAddress || '',
                firstName: clerkUser.firstName || undefined,
                lastName: clerkUser.lastName || undefined,
            });

            // Get user with connections
            const userWithConnections = await UserService.getUserByClerkId(
                req.clerkUserId,
            );

            return ResponseUtil.success(res, userWithConnections);
        },
    );

    /**
     * Update user profile (name)
     * PATCH /api/v1/users/me
     */
    static updateMe = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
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
        },
    );
}
