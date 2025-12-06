import { Response } from 'express';
import { createClerkClient } from '@clerk/backend';

import { UserService } from '@/services/user.service';

import { ResponseUtil } from '@/utils/response';

import { config } from '@/config/env';
import { ServiceAuthRequest } from '@/types';
import { SQSService } from '@/services/sqs.service';
import { logger } from '@/utils/logger';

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
            // PATH 1: Existing user - update refresh token if available
            const oauthTokens = await clerk.users.getUserOauthAccessToken(
                req.clerkUserId,
                'microsoft',
            );

            if (oauthTokens.data && oauthTokens.data.length > 0) {
                const tokenData = oauthTokens.data[0];
                if (tokenData.token) {
                    await UserService.updateRefreshToken(
                        req.clerkUserId,
                        tokenData.token,
                    );
                }
            }
        }
        else {
            // PATH 2: New user - create user and set up refresh token
            const clerkUser = await clerk.users.getUser(req.clerkUserId);

            // Create user in database
            user = await UserService.createUser({
                clerkId: req.clerkUserId,
                email: clerkUser.emailAddresses[0]?.emailAddress || '',
                firstName: clerkUser.firstName || undefined,
                lastName: clerkUser.lastName || undefined,
            });

            // Fetch and store Microsoft OAuth refresh token
            const oauthTokens = await clerk.users.getUserOauthAccessToken(
                clerkUser.id,
                'microsoft',
            );

            if (oauthTokens.data && oauthTokens.data.length > 0) {
                const tokenData = oauthTokens.data[0];

                if (tokenData.token) {
                    await UserService.updateRefreshToken(
                        req.clerkUserId,
                        tokenData.token,
                    );
                }
            }

            // TODO: handle retry etc
            // Publish message to SQS queue to begin data ingestion
            const sqsMessageId = await SQSService.publishMessage({
                messageType: 'ingest-begin',
                data: {
                    user: {
                        clerkId: user.clerkId,
                        userId: user.id,
                    },
                },
            });

            logger.info('Data ingestion signaled', {
                userId: user.id,
                sqsMessageId,
            });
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
}
