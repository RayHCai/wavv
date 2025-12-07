import { config } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { createClerkClient } from '@clerk/backend';

import { logger } from '@/utils/logger';

export interface SharePointTokenResponse {
    accessToken: string;
    expiresIn: number;
}

export class SharePointService {
    /**
     * Get a fresh access token for Microsoft/SharePoint API
     * This uses Clerk's OAuth token management which handles refresh automatically
     */
    static async getAccessToken(
        userId: string,
    ): Promise<SharePointTokenResponse> {
        try {
            // Fetch user to get their Clerk ID
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                    id: true,
                    clerkId: true,
                },
            });

            if (!user) {
                throw new Error('User not found');
            }

            if (!user.clerkId) {
                throw new Error('User is not linked to Clerk');
            }

            // Initialize Clerk client
            const clerk = createClerkClient({
                secretKey: config.auth.clerkSecretKey,
            });

            // Get fresh OAuth access token from Clerk
            // Clerk automatically handles token refresh using the stored refresh token
            const oauthTokens = await clerk.users.getUserOauthAccessToken(
                user.clerkId,
                'microsoft',
            );

            if (!oauthTokens.data || oauthTokens.data.length === 0) {
                throw new Error(
                    'No Microsoft OAuth connection found for this user',
                );
            }

            const tokenData = oauthTokens.data[0];

            if (!tokenData.token) {
                throw new Error('No access token available');
            }

            logger.info('Successfully retrieved Microsoft access token', {
                userId,
                provider: tokenData.provider,
            });

            // Return the access token
            // Note: Clerk doesn't expose expires_in, so we set a conservative default
            return {
                accessToken: tokenData.token,
                expiresIn: 3600, // 1 hour - conservative estimate
            };
        }
        catch (error) {
            logger.error('Error getting access token from Clerk', {
                error,
                userId,
            });
            throw error;
        }
    }
}
