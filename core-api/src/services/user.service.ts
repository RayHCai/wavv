import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { OrganizationRole } from '@prisma/client';

export interface CompleteOnboardingParams {
    clerkId: string;
    email: string;
    firstName: string;
    lastName: string;
    organizationName: string;
}

export interface JoinOrganizationParams {
    clerkId: string;
    email: string;
    firstName: string;
    lastName: string;
    organizationId: string;
}

export interface UpdateUserParams {
    firstName?: string;
    lastName?: string;
}

function generateSlug(name: string): string {
    return (
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .substring(0, 60) +
        '-' +
        Date.now().toString(36)
    );
}

export class UserService {
    /**
     * Find a user by Clerk ID
     * Returns null if user doesn't exist (pre-onboarding state)
     */
    static async findUserByClerkId(clerkId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { clerkId, deletedAt: null },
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
     * Complete onboarding for a new user.
     * Creates Organization + User + Personal Workspace + WorkspaceMembership in a single transaction.
     * This is the first DB record creation — no User record exists before this.
     * Idempotent: if the user already exists, returns the existing records.
     */
    static async completeOnboarding(params: CompleteOnboardingParams) {
        try {
            // Idempotency: if the user was already created (e.g. retry after
            // a partial failure or a double-submit), return the existing data
            // instead of failing with a unique-constraint error.
            // Also match by email to handle cases where a user record exists with
            // this email but a different clerkId (e.g. re-auth via a different OAuth flow).
            const existingUser = await prisma.user.findFirst({
                where: {
                    OR: [{ clerkId: params.clerkId }, { email: params.email }],
                },
                include: { organization: true },
            });

            if (existingUser) {
                logger.info(
                    'completeOnboarding called for existing user — returning existing records',
                    {
                        userId: existingUser.id,
                        clerkId: params.clerkId,
                        wasDeleted: !!existingUser.deletedAt,
                    },
                );

                // Sync the clerkId if it changed and/or restore a soft-deleted user
                const needsUpdate =
                    existingUser.clerkId !== params.clerkId ||
                    existingUser.deletedAt !== null;
                if (needsUpdate) {
                    await prisma.user.update({
                        where: { id: existingUser.id },
                        data: {
                            clerkId: params.clerkId,
                            deletedAt: null,
                        },
                    });
                }

                return {
                    organization: existingUser.organization,
                    user: {
                        ...existingUser,
                        clerkId: params.clerkId,
                        deletedAt: null,
                    },
                    workspace: null,
                };
            }

            const result = await prisma.$transaction(async (tx) => {
                // Create Organization
                const organization = await tx.organization.create({
                    data: {
                        name: params.organizationName,
                        slug: generateSlug(params.organizationName),
                    },
                });

                // Create User as ADMIN of the new org
                const user = await tx.user.create({
                    data: {
                        clerkId: params.clerkId,
                        email: params.email,
                        firstName: params.firstName,
                        lastName: params.lastName,
                        organizationId: organization.id,
                        organizationRole: OrganizationRole.ADMIN,
                    },
                });

                // Create personal workspace
                const workspace = await tx.workspace.create({
                    data: {
                        name: 'My Workspace',
                        description: 'Personal workspace',
                        isPersonal: true,
                        organizationId: organization.id,
                    },
                });

                // Create workspace membership (OWNER)
                await tx.workspaceMembership.create({
                    data: {
                        userId: user.id,
                        workspaceId: workspace.id,
                        role: 'OWNER',
                    },
                });

                return { organization, user, workspace };
            });

            logger.info('Onboarding completed', {
                userId: result.user.id,
                organizationId: result.organization.id,
                workspaceId: result.workspace.id,
                clerkId: params.clerkId,
            });

            return result;
        }
        catch (error) {
            logger.error('Error completing onboarding', {
                error,
                clerkId: params.clerkId,
            });
            throw error;
        }
    }

    /**
     * Join an existing organization (for invited users).
     * Creates User with organizationRole = MEMBER.
     */
    static async joinOrganization(params: JoinOrganizationParams) {
        try {
            const user = await prisma.user.create({
                data: {
                    clerkId: params.clerkId,
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                    organizationId: params.organizationId,
                    organizationRole: OrganizationRole.MEMBER,
                },
                include: {
                    organization: true,
                },
            });

            logger.info('User joined organization', {
                userId: user.id,
                organizationId: params.organizationId,
                clerkId: params.clerkId,
            });

            return user;
        }
        catch (error) {
            logger.error('Error joining organization', {
                error,
                clerkId: params.clerkId,
                organizationId: params.organizationId,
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
                where: { id: userId, deletedAt: null },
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
     * Save selected SharePoint sites for an organization
     */
    static async saveSelectedSites(
        organizationId: string,
        sites: Array<{ id: string; name: string; webUrl: string }>,
    ): Promise<
        Array<{ id: string; siteId: string; siteName: string; webUrl: string }>
    > {
        try {
            await prisma.selectedSharePointSite.deleteMany({
                where: { organizationId },
            });

            await prisma.selectedSharePointSite.createMany({
                data: sites.map((site) => ({
                    organizationId,
                    siteId: site.id,
                    siteName: site.name,
                    webUrl: site.webUrl,
                })),
            });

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
     * Abandon user onboarding — soft-delete user and delete organization
     */
    static async abandonUserOnboarding(clerkId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: { organization: true },
            });

            if (!user) {
                logger.warn('User not found for abandon onboarding', {
                    clerkId,
                });
                return { success: true };
            }

            if (user.organizationId) {
                await OrganizationService.deleteOrganization(
                    user.organizationId,
                );
            }

            await prisma.user.update({
                where: { clerkId },
                data: { deletedAt: new Date() },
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

// Import at bottom to avoid circular dependency
import { OrganizationService } from './organization.service';
