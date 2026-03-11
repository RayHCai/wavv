import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { OrganizationRole } from '@prisma/client';

export interface CreateOrganizationParams {
    name: string;
    userId: string;
}

export interface UpdateOrganizationParams {
    name: string;
}

export interface UpdateOrganizationDetailsParams {
    industry?: string;
    size?: string;
    description?: string;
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

export class OrganizationService {
    /**
     * Create a new organization and set the user as ADMIN
     */
    static async createOrganization(params: CreateOrganizationParams) {
        try {
            const organization = await prisma.$transaction(async (tx) => {
                const newOrg = await tx.organization.create({
                    data: {
                        name: params.name,
                        slug: generateSlug(params.name),
                    },
                    include: {
                        users: true,
                    },
                });

                // Set the creating user's organization and role
                await tx.user.update({
                    where: { id: params.userId },
                    data: {
                        organizationId: newOrg.id,
                        organizationRole: OrganizationRole.ADMIN,
                    },
                });

                return newOrg;
            });

            logger.info('Created new organization', {
                organizationId: organization.id,
                organizationName: params.name,
                userId: params.userId,
            });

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
                        where: { deletedAt: null },
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                            createdAt: true,
                        },
                    },
                    sharepointSites: true,
                    _count: {
                        select: {
                            documents: true,
                            users: {
                                where: { deletedAt: null },
                            },
                            chatConversations: true,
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
     * Update organization details (industry, size, description)
     */
    static async updateOrganizationDetails(
        organizationId: string,
        params: UpdateOrganizationDetailsParams,
    ) {
        try {
            const organization = await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    industry: params.industry,
                    size: params.size,
                    description: params.description,
                },
            });

            logger.info('Updated organization details', { organizationId });

            return organization;
        }
        catch (error) {
            logger.error('Error updating organization details', {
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
                        where: { deletedAt: null },
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                            createdAt: true,
                        },
                    },
                    _count: {
                        select: {
                            documents: true,
                            users: {
                                where: { deletedAt: null },
                            },
                            chatConversations: true,
                        },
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
     * Delete an organization — soft-delete all users
     */
    static async deleteOrganization(organizationId: string) {
        try {
            await prisma.user.updateMany({
                where: { organizationId },
                data: { deletedAt: new Date() },
            });

            logger.info('Deleted organization (soft-deleted all users)', {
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
                    deletedAt: null,
                },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    organizationRole: true,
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
     * Remove a user from an organization — soft-delete
     */
    static async removeUserFromOrganization(
        organizationId: string,
        userId: string,
    ) {
        try {
            const user = await prisma.user.findFirst({
                where: {
                    id: userId,
                    organizationId,
                    deletedAt: null,
                },
            });

            if (!user) {
                throw new Error(
                    'User not found or does not belong to this organization',
                );
            }

            const updatedUser = await prisma.user.update({
                where: { id: userId },
                data: { deletedAt: new Date() },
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

    /**
     * Update a member's organization role (ADMIN or MEMBER)
     */
    static async updateMemberRole(
        organizationId: string,
        userId: string,
        role: OrganizationRole,
    ) {
        try {
            const user = await prisma.user.findFirst({
                where: {
                    id: userId,
                    organizationId,
                    deletedAt: null,
                },
            });

            if (!user) {
                throw new Error(
                    'User not found or does not belong to this organization',
                );
            }

            const updatedUser = await prisma.user.update({
                where: { id: userId },
                data: { organizationRole: role },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    organizationRole: true,
                },
            });

            logger.info('Updated member role', {
                organizationId,
                userId,
                role,
            });

            return updatedUser;
        }
        catch (error) {
            logger.error('Error updating member role', {
                error,
                organizationId,
                userId,
                role,
            });
            throw error;
        }
    }

    /**
     * Check if an organization is within its shell limits for a given resource type.
     * Throws if the limit is exceeded.
     */
    static async checkLimit(
        organizationId: string,
        type: 'user' | 'document' | 'chat',
    ) {
        const org = await prisma.organization.findUnique({
            where: { id: organizationId },
            select: {
                userLimit: true,
                documentLimit: true,
                chatLimit: true,
                _count: {
                    select: {
                        users: { where: { deletedAt: null } },
                        documents: true,
                        chatConversations: true,
                    },
                },
            },
        });

        if (!org) throw new Error('Organization not found');

        if (
            type === 'user' &&
            org.userLimit !== null &&
            org.userLimit !== undefined
        ) {
            if (org._count.users >= org.userLimit) {
                throw new Error(
                    `User limit reached. Your plan allows up to ${org.userLimit} members.`,
                );
            }
        }

        if (
            type === 'document' &&
            org.documentLimit !== null &&
            org.documentLimit !== undefined
        ) {
            if (org._count.documents >= org.documentLimit) {
                throw new Error(
                    `Document limit reached. Your plan allows up to ${org.documentLimit} documents.`,
                );
            }
        }

        if (
            type === 'chat' &&
            org.chatLimit !== null &&
            org.chatLimit !== undefined
        ) {
            if (org._count.chatConversations >= org.chatLimit) {
                throw new Error(
                    `Chat limit reached. Your plan allows up to ${org.chatLimit} conversations.`,
                );
            }
        }
    }

    /**
     * Update shell limits for an organization
     */
    static async updateLimits(
        organizationId: string,
        params: {
            userLimit?: number | null;
            documentLimit?: number | null;
            chatLimit?: number | null;
        },
    ) {
        try {
            const organization = await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    userLimit: params.userLimit,
                    documentLimit: params.documentLimit,
                    chatLimit: params.chatLimit,
                },
            });

            logger.info('Updated organization limits', {
                organizationId,
                params,
            });
            return organization;
        }
        catch (error) {
            logger.error('Error updating organization limits', {
                error,
                organizationId,
            });
            throw error;
        }
    }
}
