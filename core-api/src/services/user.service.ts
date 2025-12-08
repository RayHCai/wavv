import { prisma } from '@/lib/prisma';

import { logger } from '@/utils/logger';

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
            const user = await prisma.user.findUnique({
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

    /**
     * Mark user's onboarding as complete
     */
    static async completeOnboarding(clerkId: string) {
        try {
            const user = await prisma.user.update({
                where: { clerkId },
                data: {
                    hasCompletedOnboarding: true,
                },
            });

            logger.info('Marked onboarding as complete', {
                userId: user.id,
                clerkId,
            });

            return user;
        }
        catch (error) {
            logger.error('Error completing onboarding', {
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
}
