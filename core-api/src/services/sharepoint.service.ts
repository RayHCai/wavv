import { config } from '@/config/env';
import { prisma } from '@/lib/prisma';

import { logger } from '@/utils/logger';
import { EncryptionUtil } from '@/utils/encryption';

export interface SharePointTokenResponse {
    accessToken: string;
    expiresIn: number;
}

export interface MicrosoftTokenResponse {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    token_type: string;
    scope: string;
}

export class SharePointService {
    /**
     * Exchange a refresh token for a new access token
     * This endpoint is designed to be called by internal services
     */
    static async exchangeRefreshTokenForAccessToken(
        userId: string,
    ): Promise<SharePointTokenResponse> {
        try {
            // Fetch user with encrypted refresh token
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                    id: true,
                    refreshToken: true,
                },
            });

            if (!user) {
                throw new Error('User not found');
            }

            if (!user.refreshToken) {
                throw new Error('No SharePoint connection found for this user');
            }

            // Decrypt the refresh token
            const decryptedRefreshToken = EncryptionUtil.decrypt(
                user.refreshToken,
            );

            // Exchange refresh token for access token with Microsoft
            const tokenResponse = await this.requestAccessToken(
                decryptedRefreshToken,
            );

            // If Microsoft provided a new refresh token, update it in the database
            if (tokenResponse.refresh_token) {
                await this.updateRefreshToken(
                    userId,
                    tokenResponse.refresh_token,
                );
            }

            logger.info(
                'Successfully exchanged refresh token for access token',
                {
                    userId,
                    expiresIn: tokenResponse.expires_in,
                },
            );

            return {
                accessToken: tokenResponse.access_token,
                expiresIn: tokenResponse.expires_in,
            };
        }
        catch (error) {
            logger.error('Error exchanging refresh token', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Request a new access token from Microsoft OAuth endpoint
     */
    private static async requestAccessToken(
        refreshToken: string,
    ): Promise<MicrosoftTokenResponse> {
        try {
            const tokenUrl = `https://login.microsoftonline.com/${config.azure.tenantId}/oauth2/v2.0/token`;

            const response = await fetch(tokenUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({
                    client_id: config.azure.clientId,
                    client_secret: config.azure.clientSecret,
                    refresh_token: refreshToken,
                    grant_type: 'refresh_token',
                    scope: 'Files.Read Sites.Read.All offline_access',
                }),
            });

            if (!response.ok) {
                const errorData = await response.json();
                logger.error('Microsoft token exchange failed', {
                    status: response.status,
                    error: errorData,
                });
                throw new Error(
                    `Failed to exchange refresh token: ${response.status} ${JSON.stringify(errorData)}`,
                );
            }

            const tokens = (await response.json()) as MicrosoftTokenResponse;

            return tokens;
        }
        catch (error) {
            logger.error('Error requesting access token from Microsoft', {
                error,
            });
            throw error;
        }
    }

    /**
     * Update the encrypted refresh token in the database
     */
    private static async updateRefreshToken(
        userId: string,
        newRefreshToken: string,
    ): Promise<void> {
        try {
            const encryptedToken = EncryptionUtil.encrypt(newRefreshToken);

            await prisma.user.update({
                where: { id: userId },
                data: {
                    refreshToken: encryptedToken,
                },
            });

            logger.info('Updated refresh token for user', { userId });
        }
        catch (error) {
            logger.error('Error updating refresh token', {
                error,
                userId,
            });
            throw error;
        }
    }
}
