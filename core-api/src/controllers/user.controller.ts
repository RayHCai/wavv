import { Response } from 'express';
import { createClerkClient } from '@clerk/backend';

import { UserService } from '@/services/user.service';

import { ResponseUtil } from '@/utils/response';

import { config } from '@/config/env';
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

        const clerk = createClerkClient({
            secretKey: config.auth.clerkSecretKey,
        });

        // Check if user exists in our database
        let user = await UserService.findUserByClerkId(req.clerkUserId);

        if (user) {
            // PATH 1: Existing user - user already exists
            // Note: Clerk manages OAuth tokens internally, no need to store them ourselves
        }
        else {
            // PATH 2: New user - create user
            const clerkUser = await clerk.users.getUser(req.clerkUserId);

            // Create user in database
            user = await UserService.createUser({
                clerkId: req.clerkUserId,
                email: clerkUser.emailAddresses[0]?.emailAddress || '',
                firstName: clerkUser.firstName || undefined,
                lastName: clerkUser.lastName || undefined,
            });

            // Note: Clerk manages OAuth tokens internally, no need to store them ourselves

            // TODO: handle retry etc
            // Publish message to SQS queue to begin data ingestion
            // const sqsMessageId = await SQSService.publishMessage({
            //     messageType: 'ingest-begin',
            //     data: {
            //         user: {
            //             clerkId: user.clerkId,
            //             userId: user.id,
            //         },
            //     },
            // });

            // logger.info('Data ingestion signaled', {
            //     userId: user.id,
            //     sqsMessageId,
            // });
        }

        // Return user data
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
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const user = await UserService.completeOnboarding(req.clerkUserId);

        return ResponseUtil.success(res, user);
    }
}
