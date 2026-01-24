import { prisma } from '@/lib/prisma';

import { logger } from '@/utils/logger';
import { SQSService } from './sqs.service';

export interface CreateUserParams {
    clerkId: string;
    email: string;
    firstName?: string;
    lastName?: string;
}

export interface UpdateUserParams {
    firstName?: string;
    lastName?: string;
}

export class UserService {
    /**
     * Find a user by Clerk ID
     * Returns null if user doesn't exist
     * Includes organization details (needed for onboarding status checks)
     */
    static async findUserByClerkId(clerkId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: {
                    organization: {
                        include: {
                            sharepointSites: true,
                        },
                    },
                },
            });

            return user;
        }
        catch (error) {
            logger.error('Error finding user by Clerk ID', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Create a new user (idempotent - returns existing user if already exists)
     * Uses upsert to prevent race conditions
     */
    static async createUser(params: CreateUserParams) {
        try {
            const user = await prisma.user.upsert({
                where: { clerkId: params.clerkId },
                update: {
                    // Update email/name if they've changed in Clerk
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
                create: {
                    clerkId: params.clerkId,
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
            });

            logger.info('Created or retrieved user', {
                userId: user.id,
                clerkId: params.clerkId,
                email: params.email,
            });

            return user;
        }
        catch (error) {
            logger.error('Error creating/retrieving user', {
                error,
                clerkId: params.clerkId,
                email: params.email,
            });
            throw error;
        }
    }

    /**
     * Update user profile
     */
    static async updateUser(clerkId: string, params: UpdateUserParams) {
        try {
            const user = await prisma.user.update({
                where: { clerkId },
                data: {
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
            });

            logger.info('Updated user profile', {
                userId: user.id,
                clerkId,
            });

            return user;
        }
        catch (error) {
            logger.error('Error updating user', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Get user by database ID
     */
    static async getUserById(userId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
            });

            return user;
        }
        catch (error) {
            logger.error('Error getting user by ID', {
                error,
                userId,
            });
            throw error;
        }
    }

    static async ingestUserSharePoint(clerkId: string) {
        try {
            const user = await prisma.user.findUniqueOrThrow({
                where: { clerkId },
                include: {
                    organization: {
                        include: {
                            sharepointSites: true,
                        },
                    },
                },
            });

            if (!user.organization) {
                logger.warn('User has no organization', {
                    userId: user.id,
                    clerkId,
                });
                return;
            }

            if (
                !user.organization.sharepointSites ||
                user.organization.sharepointSites.length === 0
            ) {
                logger.warn('No SharePoint sites to ingest', {
                    userId: user.id,
                    organizationId: user.organization.id,
                    clerkId,
                });
                return;
            }

            // Prepare batch messages for all sites
            const messages = user.organization.sharepointSites.map(
                (site: { siteId: string }) => ({
                    messageType: 'ingest-begin',
                    data: {
                        siteId: site.siteId,
                        user: {
                            clerkId: user.clerkId,
                            userId: user.id,
                        },
                    },
                }),
            );

            // Send batch messages to SQS
            const result = await SQSService.publishBatchMessages(messages);

            // Update status to PROCESSING only for successfully sent messages
            if (result.successful.length > 0) {
                const successfulSiteIds = result.successful.map(
                    (s) => s.message.data.siteId,
                );

                await prisma.selectedSharePointSite.updateMany({
                    where: {
                        organizationId: user.organization.id,
                        siteId: {
                            in: successfulSiteIds,
                        },
                    },
                    data: {
                        status: 'PROCESSING',
                    },
                });

                logger.info(
                    'Successfully sent messages and updated site status',
                    {
                        userId: user.id,
                        organizationId: user.organization.id,
                        successfulCount: result.successful.length,
                        siteIds: successfulSiteIds,
                    },
                );
            }

            // Log failed messages
            if (result.failed.length > 0) {
                const failedSiteIds = result.failed.map(
                    (f) => f.message.data.siteId,
                );

                logger.error('Failed to send some SQS messages', {
                    userId: user.id,
                    organizationId: user.organization.id,
                    failedCount: result.failed.length,
                    siteIds: failedSiteIds,
                    errors: result.failed.map((f) => ({
                        siteId: f.message.data.siteId,
                        error: f.error,
                        code: f.code,
                    })),
                });

                // Optionally update failed sites to FAILED status
                await prisma.selectedSharePointSite.updateMany({
                    where: {
                        organizationId: user.organization.id,
                        siteId: {
                            in: failedSiteIds,
                        },
                    },
                    data: {
                        status: 'FAILED',
                    },
                });
            }

            logger.info('Data ingestion batch completed', {
                userId: user.id,
                organizationId: user.organization.id,
                totalSites: user.organization.sharepointSites.length,
                successful: result.successful.length,
                failed: result.failed.length,
            });
        }
        catch (error) {
            logger.error('Error triggering SharePoint ingestion', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Complete user onboarding - orchestrates onboarding completion and SharePoint ingestion
     * This method is idempotent and includes proper validation
     */
    static async completeUserOnboarding(clerkId: string) {
        try {
            // Validate clerkId
            if (
                !clerkId ||
                typeof clerkId !== 'string' ||
                clerkId.trim() === ''
            ) {
                const error = new Error('Invalid clerkId provided');
                logger.error('Invalid clerkId for onboarding', { clerkId });
                throw error;
            }

            // Fetch user with organization and SharePoint sites
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: {
                    organization: {
                        include: {
                            sharepointSites: true,
                        },
                    },
                },
            });

            if (!user) {
                const error = new Error('User not found');
                logger.error('User not found for onboarding', { clerkId });

                throw error;
            }

            if (user.hasCompletedOnboarding) {
                logger.info('User has already completed onboarding', {
                    userId: user.id,
                    clerkId,
                });

                return user;
            }

            if (!user.organization) {
                const error = new Error('User has no organization');

                logger.error(
                    'Attempted to complete onboarding without organization',
                    {
                        userId: user.id,
                        clerkId,
                    },
                );

                throw error;
            }

            if (
                !user.organization.sharepointSites ||
                user.organization.sharepointSites.length === 0
            ) {
                const error = new Error('No SharePoint sites selected');

                logger.error(
                    'Attempted to complete onboarding without SharePoint sites',
                    {
                        userId: user.id,
                        organizationId: user.organization.id,
                        clerkId,
                    },
                );

                throw error;
            }

            // Mark onboarding as complete
            const updatedUser = await prisma.user.update({
                where: { clerkId },
                data: {
                    hasCompletedOnboarding: true,
                },
                include: {
                    organization: {
                        include: {
                            sharepointSites: true,
                        },
                    },
                },
            });

            logger.info('Marked onboarding as complete', {
                userId: updatedUser.id,
                organizationId: updatedUser.organization?.id,
                clerkId,
            });

            await this.ingestUserSharePoint(clerkId);

            return updatedUser;
        }
        catch (error) {
            logger.error('Error in completeUserOnboarding', {
                error,
                clerkId,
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
     * Update the status of a specific SharePoint site
     */
    static async updateSharePointSiteStatus(
        siteId: string,
        organizationId: string,
        status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED',
    ) {
        try {
            const updatedSite = await prisma.selectedSharePointSite.updateMany({
                where: {
                    siteId,
                    organizationId,
                },
                data: {
                    status,
                },
            });

            if (updatedSite.count === 0) {
                throw new Error(
                    'SharePoint site not found for this organization',
                );
            }

            logger.info('Updated SharePoint site status', {
                siteId,
                organizationId,
                status,
            });

            return updatedSite;
        }
        catch (error) {
            logger.error('Error updating SharePoint site status', {
                error,
                siteId,
                organizationId,
                status,
            });
            throw error;
        }
    }

    /**
     * Update the status of multiple SharePoint sites
     */
    static async updateMultipleSharePointSiteStatus(
        siteIds: string[],
        organizationId: string,
        status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED',
    ) {
        try {
            const updatedSites = await prisma.selectedSharePointSite.updateMany(
                {
                    where: {
                        siteId: {
                            in: siteIds,
                        },
                        organizationId,
                    },
                    data: {
                        status,
                    },
                },
            );

            logger.info('Updated multiple SharePoint sites status', {
                organizationId,
                status,
                sitesCount: updatedSites.count,
            });

            return updatedSites;
        }
        catch (error) {
            logger.error('Error updating multiple SharePoint sites status', {
                error,
                organizationId,
                status,
                siteIdsCount: siteIds.length,
            });
            throw error;
        }
    }
}
