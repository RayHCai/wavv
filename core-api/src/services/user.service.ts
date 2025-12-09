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
     */
    static async findUserByClerkId(clerkId: string) {
        try {
            const user = await prisma.user.findUniqueOrThrow({
                where: { clerkId },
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
     * Create a new user
     */
    static async createUser(params: CreateUserParams) {
        try {
            const user = await prisma.user.create({
                data: {
                    clerkId: params.clerkId,
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
            });

            logger.info('Created new user', {
                userId: user.id,
                clerkId: params.clerkId,
                email: params.email,
            });

            return user;
        }
        catch (error) {
            logger.error('Error creating user', {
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
                    selectedSharePointSites: true,
                },
            });

            if (
                !user.selectedSharePointSites ||
                user.selectedSharePointSites.length === 0
            ) {
                logger.warn('No SharePoint sites to ingest', {
                    userId: user.id,
                    clerkId,
                });
                return;
            }

            // Prepare batch messages for all sites
            const messages = user.selectedSharePointSites.map((site) => ({
                messageType: 'ingest-begin',
                data: {
                    siteId: site.siteId,
                    user: {
                        clerkId: user.clerkId,
                        userId: user.id,
                    },
                },
            }));

            // Send batch messages to SQS
            const result = await SQSService.publishBatchMessages(messages);

            // Update status to PROCESSING only for successfully sent messages
            if (result.successful.length > 0) {
                const successfulSiteIds = result.successful.map(
                    (s) => s.message.data.siteId,
                );

                // TODO: I don't think that this works

                await prisma.selectedSharePointSite.updateMany({
                    where: {
                        userId: user.id,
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
                        userId: user.id,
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
                totalSites: user.selectedSharePointSites.length,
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

            // Fetch user with selected sites
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: {
                    selectedSharePointSites: true,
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

            if (
                !user.selectedSharePointSites ||
                user.selectedSharePointSites.length === 0
            ) {
                const error = new Error('No SharePoint sites selected');

                logger.error(
                    'Attempted to complete onboarding without SharePoint sites',
                    {
                        userId: user.id,
                        clerkId,
                    },
                );

                throw error;
            }

            // Mark onboarding as complete
            const updatedUser = await prisma.user.update({
                where: { clerkId },
                data: {
                    // ! temp dev
                    // hasCompletedOnboarding: true,
                },
                include: {
                    selectedSharePointSites: true,
                },
            });

            logger.info('Marked onboarding as complete', {
                userId: updatedUser.id,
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

    /**
     * Update the status of a specific SharePoint site
     */
    static async updateSharePointSiteStatus(
        siteId: string,
        userId: string,
        status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED',
    ) {
        try {
            const updatedSite = await prisma.selectedSharePointSite.updateMany({
                where: {
                    siteId,
                    userId,
                },
                data: {
                    status,
                },
            });

            if (updatedSite.count === 0) {
                throw new Error('SharePoint site not found for this user');
            }

            logger.info('Updated SharePoint site status', {
                siteId,
                userId,
                status,
            });

            return updatedSite;
        }
        catch (error) {
            logger.error('Error updating SharePoint site status', {
                error,
                siteId,
                userId,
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
        userId: string,
        status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED',
    ) {
        try {
            const updatedSites = await prisma.selectedSharePointSite.updateMany(
                {
                    where: {
                        siteId: {
                            in: siteIds,
                        },
                        userId,
                    },
                    data: {
                        status,
                    },
                },
            );

            logger.info('Updated multiple SharePoint sites status', {
                userId,
                status,
                sitesCount: updatedSites.count,
            });

            return updatedSites;
        }
        catch (error) {
            logger.error('Error updating multiple SharePoint sites status', {
                error,
                userId,
                status,
                siteIdsCount: siteIds.length,
            });
            throw error;
        }
    }
}
