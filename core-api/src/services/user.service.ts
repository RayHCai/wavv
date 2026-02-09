import { prisma } from '@/lib/prisma';

import { logger } from '@/utils/logger';
import { SharePointService } from './sharepoint.service';
import { OrganizationService } from './organization.service';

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

            // Trigger SharePoint ingestion (organization is guaranteed to exist from validation above)
            if (updatedUser.organization) {
                await SharePointService.ingestOrganizationSharePoint(
                    updatedUser.organization.id,
                    {
                        clerkId: updatedUser.clerkId,
                        userId: updatedUser.id,
                    },
                );
            }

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
     * Abandon user onboarding - marks user as inactive and deletes organization
     * Idempotent - safe to call multiple times
     */
    static async abandonUserOnboarding(clerkId: string) {
        try {
            // Find user with organization
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: { organization: true },
            });

            if (!user) {
                logger.warn('User not found for abandon onboarding', {
                    clerkId,
                });
                return { success: true }; // Idempotent
            }

            // Delete organization if it exists
            if (user.organizationId) {
                await OrganizationService.deleteOrganization(
                    user.organizationId,
                );
            }

            // Mark user as inactive
            await prisma.user.update({
                where: { clerkId },
                data: { active: false },
            });

            logger.info('User abandoned onboarding', {
                userId: user.id,
                clerkId,
                hadOrganization: !!user.organizationId,
            });

            return { success: true };
        }
        catch (error) {
            logger.error('Error abandoning user onboarding', {
                error,
                clerkId,
            });
            throw error;
        }
    }
}
