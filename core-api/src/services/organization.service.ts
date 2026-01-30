import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateOrganizationParams {
    name: string;
    userId: string;
}

export interface UpdateOrganizationParams {
    name: string;
}

export class OrganizationService {
    /**
     * Create a new organization and link the user to it
     */
    static async createOrganization(params: CreateOrganizationParams) {
        try {
            // Find the OrganizationAdmin role
            const organizationAdminRole = await prisma.role.findFirst({
                where: { name: 'OrganizationAdmin' },
            });

            if (!organizationAdminRole) {
                throw new Error(
                    'OrganizationAdmin role not found. Please run the seed script.',
                );
            }

            // Create organization, connect user, and assign OrganizationAdmin role in a transaction
            const organization = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Create the organization and connect the user
                    const newOrg = await tx.organization.create({
                        data: {
                            name: params.name,
                            users: {
                                connect: { id: params.userId },
                            },
                        },
                        include: {
                            users: true,
                        },
                    });

                    // Create role assignment for the creating user
                    await tx.roleAssignment.create({
                        data: {
                            roleId: organizationAdminRole.id,
                            userId: params.userId,
                            organizationId: newOrg.id,
                        },
                    });

                    return newOrg;
                },
            );

            logger.info(
                'Created new organization with OrganizationAdmin role assignment',
                {
                    organizationId: organization.id,
                    organizationName: params.name,
                    userId: params.userId,
                },
            );

            return organization;
        }
        catch (error) {
            logger.error('Error creating organization', {
                error,
                name: params.name,
                userId: params.userId,
            });
            throw error;
        }
    }

    /**
     * Get an organization by ID
     */
    static async getOrganizationById(organizationId: string) {
        try {
            const organization = await prisma.organization.findUnique({
                where: { id: organizationId },
                include: {
                    users: {
                        where: { active: true },
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            active: true,
                            createdAt: true,
                        },
                    },
                    sharepointSites: true,
                    _count: {
                        select: {
                            documents: true,
                        },
                    },
                },
            });

            return organization;
        }
        catch (error) {
            logger.error('Error getting organization by ID', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Rename an organization
     */
    static async renameOrganization(
        organizationId: string,
        params: UpdateOrganizationParams,
    ) {
        try {
            const organization = await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    name: params.name,
                },
                include: {
                    users: {
                        where: { active: true },
                    },
                },
            });

            logger.info('Renamed organization', {
                organizationId,
                newName: params.name,
            });

            return organization;
        }
        catch (error) {
            logger.error('Error renaming organization', {
                error,
                organizationId,
                newName: params.name,
            });
            throw error;
        }
    }

    /**
     * Delete an organization - marks all users in the organization as inactive
     */
    static async deleteOrganization(organizationId: string) {
        try {
            // Mark all users in the organization as inactive
            await prisma.user.updateMany({
                where: { organizationId },
                data: { active: false },
            });

            logger.info('Deleted organization (marked all users as inactive)', {
                organizationId,
            });

            return { success: true, organizationId };
        }
        catch (error) {
            logger.error('Error deleting organization', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Get all members of an organization
     */
    static async getOrganizationMembers(organizationId: string) {
        try {
            const members = await prisma.user.findMany({
                where: {
                    organizationId,
                    active: true,
                },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    active: true,
                    createdAt: true,
                },
            });

            return members;
        }
        catch (error) {
            logger.error('Error getting organization members', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Remove a user from an organization - marks the user as inactive
     */
    static async removeUserFromOrganization(
        organizationId: string,
        userId: string,
    ) {
        try {
            // Verify the user belongs to this organization
            const user = await prisma.user.findFirst({
                where: {
                    id: userId,
                    organizationId,
                },
            });

            if (!user) {
                throw new Error(
                    'User not found or does not belong to this organization',
                );
            }

            // Mark user as inactive
            const updatedUser = await prisma.user.update({
                where: { id: userId },
                data: { active: false },
            });

            logger.info('Removed user from organization', {
                organizationId,
                userId,
            });

            return updatedUser;
        }
        catch (error) {
            logger.error('Error removing user from organization', {
                error,
                organizationId,
                userId,
            });
            throw error;
        }
    }
}
