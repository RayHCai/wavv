import { config } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { createClerkClient } from '@clerk/backend';

import { logger } from '@/utils/logger';
import { SQSService } from './sqs.service';
import { ServiceJobService } from './service-job.service';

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
     * Save selected SharePoint sites for an organization
     */
    static async saveSelectedSites(
        organizationId: string,
        sites: Array<{ id: string; name: string; webUrl: string }>,
    ): Promise<
        Array<{ id: string; siteId: string; siteName: string; webUrl: string }>
    > {
        try {
            // Delete existing selected sites for this organization
            await prisma.selectedSharePointSite.deleteMany({
                where: { organizationId },
            });

            // Create new selected sites
            await prisma.selectedSharePointSite.createMany({
                data: sites.map((site) => ({
                    organizationId,
                    siteId: site.id,
                    siteName: site.name,
                    webUrl: site.webUrl,
                })),
            });

            // Fetch and return the created sites
            const savedSites = await prisma.selectedSharePointSite.findMany({
                where: { organizationId },
                select: {
                    id: true,
                    siteId: true,
                    siteName: true,
                    webUrl: true,
                },
            });

            logger.info('Successfully saved selected SharePoint sites', {
                organizationId,
                sitesCount: savedSites.length,
            });

            return savedSites;
        }
        catch (error) {
            logger.error('Error saving selected SharePoint sites', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Get selected SharePoint sites for an organization
     */
    static async getSelectedSites(
        organizationId: string,
    ): Promise<
        Array<{ id: string; siteId: string; siteName: string; webUrl: string }>
    > {
        try {
            const selectedSites = await prisma.selectedSharePointSite.findMany({
                where: { organizationId },
                select: {
                    id: true,
                    siteId: true,
                    siteName: true,
                    webUrl: true,
                },
            });

            logger.info('Successfully fetched selected SharePoint sites', {
                organizationId,
                sitesCount: selectedSites.length,
            });

            return selectedSites;
        }
        catch (error) {
            logger.error('Error fetching selected SharePoint sites', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Get a single SharePoint site by its ID
     * Used for service-to-service calls to get organization ID
     */
    static async getSiteById(siteId: string): Promise<{
        id: string;
        siteId: string;
        siteName: string;
        webUrl: string;
        organizationId: string;
    }> {
        try {
            const site = await prisma.selectedSharePointSite.findUnique({
                where: { id: siteId },
                select: {
                    id: true,
                    siteId: true,
                    siteName: true,
                    webUrl: true,
                    organizationId: true,
                },
            });

            if (!site) {
                throw new Error('SharePoint site not found');
            }

            logger.info('Successfully fetched SharePoint site by ID', {
                siteId,
                organizationId: site.organizationId,
            });

            return site;
        }
        catch (error) {
            logger.error('Error fetching SharePoint site by ID', {
                error,
                siteId,
            });
            throw error;
        }
    }

    /**
     * Ingest SharePoint data for an organization
     */
    static async ingestOrganizationSharePoint(
        organizationId: string,
        user: { clerkId: string; userId: string },
    ) {
        try {
            const organization = await prisma.organization.findUniqueOrThrow({
                where: { id: organizationId },
                include: {
                    sharepointSites: true,
                },
            });

            const sharepointSites = organization.sharepointSites;

            if (!sharepointSites || sharepointSites.length === 0) {
                logger.warn('No SharePoint sites to ingest', {
                    organizationId,
                });
                return;
            }

            // Create service jobs FIRST, then prepare messages with parent job IDs
            const messagesWithJobs = await Promise.all(
                sharepointSites.map(
                    async (site: {
                        siteId: string;
                        id: string;
                        siteName: string;
                        webUrl: string;
                    }) => {
                        try {
                            // Create parent service job for this SharePoint site
                            const result =
                                await ServiceJobService.createServiceJob({
                                    jobName: `SharePoint Site Ingestion: ${site.siteName}`,
                                    description: `Ingesting documents from SharePoint site: ${site.siteName} (${site.webUrl})`,
                                    triggeredBy: 'system',
                                    organizationId,
                                    sharepointSiteId: site.id, // Database UUID for the selectedSharePointSite
                                });
                            const serviceJob = result.job;

                            logger.info(
                                'Created parent service job for SharePoint site',
                                {
                                    serviceJobId: serviceJob.id,
                                    siteId: site.siteId,
                                    siteName: site.siteName,
                                    organizationId,
                                },
                            );

                            // Return message with parent job ID
                            return {
                                messageType: 'ingest-begin' as const,
                                messageGroupId: organizationId,
                                data: {
                                    siteId: site.siteId, // Microsoft SharePoint site ID (for Graph API)
                                    selectedSharePointSiteId: site.id, // Database UUID (for S3 path)
                                    organizationId: organizationId,
                                    parentJobId: serviceJob.id as
                                        | string
                                        | undefined, // Parent job ID for tracking
                                    user: {
                                        clerkId: user.clerkId,
                                        userId: user.userId,
                                    },
                                },
                            };
                        }
                        catch (error) {
                            logger.error(
                                'Failed to create service job for site',
                                {
                                    siteId: site.siteId,
                                    siteName: site.siteName,
                                    error,
                                },
                            );
                            // Return message without parent job ID (backwards compatible)
                            return {
                                messageType: 'ingest-begin' as const,
                                messageGroupId: organizationId,
                                data: {
                                    siteId: site.siteId,
                                    selectedSharePointSiteId: site.id,
                                    organizationId: organizationId,
                                    parentJobId: undefined as
                                        | string
                                        | undefined,
                                    user: {
                                        clerkId: user.clerkId,
                                        userId: user.userId,
                                    },
                                },
                            };
                        }
                    },
                ),
            );

            // Send batch messages to SQS
            const result =
                await SQSService.publishBatchMessages(messagesWithJobs);

            // Log successful messages
            if (result.successful.length > 0) {
                const successfulSiteIds = result.successful.map(
                    (s) => s.message.data.siteId,
                );

                logger.info('Successfully sent messages to SQS', {
                    organizationId,
                    successfulCount: result.successful.length,
                    siteIds: successfulSiteIds,
                });
            }

            // Log failed messages
            if (result.failed.length > 0) {
                const failedSiteIds = result.failed.map(
                    (f) => f.message.data.siteId,
                );

                logger.error('Failed to send some SQS messages', {
                    organizationId,
                    failedCount: result.failed.length,
                    siteIds: failedSiteIds,
                    errors: result.failed.map((f) => ({
                        siteId: f.message.data.siteId,
                        error: f.error,
                        code: f.code,
                    })),
                });
            }

            logger.info('Data ingestion batch completed', {
                organizationId,
                totalSites: sharepointSites.length,
                successful: result.successful.length,
                failed: result.failed.length,
            });
        }
        catch (error) {
            logger.error('Error triggering SharePoint ingestion', {
                error,
                organizationId,
            });
            throw error;
        }
    }
}
