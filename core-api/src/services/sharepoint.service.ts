import { config } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { createClerkClient } from '@clerk/backend';

import { logger } from '@/utils/logger';

export interface SharePointTokenResponse {
    accessToken: string;
    expiresIn: number;
}

export interface SharePointSite {
    id: string;
    name: string;
    displayName: string;
    webUrl: string;
    description?: string;
    createdDateTime: string;
    lastModifiedDateTime: string;
}

export interface SharePointSitesResponse {
    sites: SharePointSite[];
}

interface GraphApiSiteResponse {
    value: Array<{
        id: string;
        name: string;
        displayName: string;
        webUrl: string;
        description?: string;
        createdDateTime: string;
        lastModifiedDateTime: string;
    }>;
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

    /**
     * Get all SharePoint sites the user has access to
     * Uses Microsoft Graph API to search for all sites
     */
    static async getUserSites(
        userId: string,
    ): Promise<SharePointSitesResponse> {
        try {
            // Get access token for Microsoft Graph API
            const { accessToken } = await this.getAccessToken(userId);

            // Call Microsoft Graph API to search for all sites user has access to
            const response = await fetch(
                'https://graph.microsoft.com/v1.0/sites?search=*',
                {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        'Content-Type': 'application/json',
                    },
                },
            );

            if (!response.ok) {
                const errorText = await response.text();
                logger.error('Microsoft Graph API error', {
                    userId,
                    status: response.status,
                    error: errorText,
                });
                throw new Error(
                    `Microsoft Graph API error: ${response.status} - ${errorText}`,
                );
            }

            const data = (await response.json()) as GraphApiSiteResponse;

            // Transform the response to our format
            const sites: SharePointSite[] = (data.value || []).map((site) => ({
                id: site.id,
                name: site.name,
                displayName: site.displayName,
                webUrl: site.webUrl,
                description: site.description,
                createdDateTime: site.createdDateTime,
                lastModifiedDateTime: site.lastModifiedDateTime,
            }));

            logger.info('Successfully fetched SharePoint sites', {
                userId,
                sitesCount: sites.length,
            });

            return { sites };
        }
        catch (error) {
            logger.error('Error fetching SharePoint sites', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Save selected SharePoint sites for a user
     */
    static async saveSelectedSites(
        userId: string,
        sites: Array<{ id: string; name: string; webUrl: string }>,
    ): Promise<
        Array<{ id: string; siteId: string; siteName: string; webUrl: string }>
    > {
        try {
            // Delete existing selected sites for this user
            await prisma.selectedSharePointSite.deleteMany({
                where: { userId },
            });

            // Create new selected sites
            await prisma.selectedSharePointSite.createMany({
                data: sites.map((site) => ({
                    userId,
                    siteId: site.id,
                    siteName: site.name,
                    webUrl: site.webUrl,
                })),
            });

            // Fetch and return the created sites
            const savedSites = await prisma.selectedSharePointSite.findMany({
                where: { userId },
                select: {
                    id: true,
                    siteId: true,
                    siteName: true,
                    webUrl: true,
                },
            });

            logger.info('Successfully saved selected SharePoint sites', {
                userId,
                sitesCount: savedSites.length,
            });

            return savedSites;
        }
        catch (error) {
            logger.error('Error saving selected SharePoint sites', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Get selected SharePoint sites for a user
     */
    static async getSelectedSites(
        userId: string,
    ): Promise<
        Array<{ id: string; siteId: string; siteName: string; webUrl: string }>
    > {
        try {
            const selectedSites = await prisma.selectedSharePointSite.findMany({
                where: { userId },
                select: {
                    id: true,
                    siteId: true,
                    siteName: true,
                    webUrl: true,
                },
            });

            logger.info('Successfully fetched selected SharePoint sites', {
                userId,
                sitesCount: selectedSites.length,
            });

            return selectedSites;
        }
        catch (error) {
            logger.error('Error fetching selected SharePoint sites', {
                error,
                userId,
            });
            throw error;
        }
    }
}
