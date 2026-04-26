import { Prisma, OrganizationRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { generateSlug } from '@/utils/slug';
import { ActionService } from './action.service';
import { s3Service } from './s3.service';
import { computeChanges, computeDeleteChanges } from '@/utils/action-helpers';
import { ActorContext } from '@/types';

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
                            agentTasks: true,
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
        actor?: ActorContext,
    ) {
        try {
            const organization = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const previousOrg = await tx.organization.findUnique({
                        where: { id: organizationId },
                        select: {
                            industry: true,
                            size: true,
                            description: true,
                        },
                    });

                    const updated = await tx.organization.update({
                        where: { id: organizationId },
                        data: {
                            industry: params.industry,
                            size: params.size,
                            description: params.description,
                        },
                    });

                    if (actor && previousOrg) {
                        const changes = computeChanges(previousOrg, params, [
                            'industry',
                            'size',
                            'description',
                        ]);
                        if (changes) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'ORGANIZATION',
                                    entityId: organizationId,
                                    changes,
                                    userId: actor.userId,
                                    actorLabel: actor.actorLabel,
                                    organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return updated;
                },
            );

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
        actor?: ActorContext,
    ) {
        try {
            const organization = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const previousOrg = await tx.organization.findUnique({
                        where: { id: organizationId },
                        select: { name: true },
                    });

                    const updated = await tx.organization.update({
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
                                    agentTasks: true,
                                },
                            },
                        },
                    });

                    if (actor && previousOrg) {
                        const changes = computeChanges(
                            previousOrg,
                            { name: params.name },
                            ['name'],
                        );
                        if (changes) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'ORGANIZATION',
                                    entityId: organizationId,
                                    changes,
                                    userId: actor.userId,
                                    actorLabel: actor.actorLabel,
                                    organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return updated;
                },
            );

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
                    guestExpiresAt: true,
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
     * Get organization members with pagination, search, and role filter.
     */
    static async getOrganizationMembersPaginated(
        organizationId: string,
        params: {
            skip: number;
            take: number;
            search?: string;
            role?: string;
        },
    ) {
        try {
            const where: Prisma.UserWhereInput = {
                organizationId,
                deletedAt: null,
            };

            if (params.search) {
                where.OR = [
                    { email: { contains: params.search, mode: 'insensitive' } },
                    {
                        firstName: {
                            contains: params.search,
                            mode: 'insensitive',
                        },
                    },
                    {
                        lastName: {
                            contains: params.search,
                            mode: 'insensitive',
                        },
                    },
                ];
            }

            if (params.role) {
                where.organizationRole = params.role as OrganizationRole;
            }

            const [members, total] = await Promise.all([
                prisma.user.findMany({
                    where,
                    select: {
                        id: true,
                        email: true,
                        firstName: true,
                        lastName: true,
                        organizationRole: true,
                        guestExpiresAt: true,
                        createdAt: true,
                        updatedAt: true,
                    },
                    orderBy: { createdAt: 'desc' },
                    skip: params.skip,
                    take: params.take,
                }),
                prisma.user.count({ where }),
            ]);

            return { members, total };
        }
        catch (error) {
            logger.error('Error getting paginated organization members', {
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
        actor?: ActorContext,
    ) {
        try {
            const updatedUser = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const user = await tx.user.findFirst({
                        where: { id: userId, organizationId, deletedAt: null },
                        select: {
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                        },
                    });

                    if (!user) {
                        throw new Error(
                            'User not found or does not belong to this organization',
                        );
                    }

                    const updated = await tx.user.update({
                        where: { id: userId },
                        data: { deletedAt: new Date() },
                    });

                    if (actor) {
                        await ActionService.createAction(
                            {
                                type: 'MEMBER_REMOVED',
                                entityType: 'ORGANIZATION',
                                entityId: organizationId,
                                changes: computeDeleteChanges(
                                    {
                                        userId,
                                        email: user.email,
                                        organizationRole: user.organizationRole,
                                    },
                                    ['userId', 'email', 'organizationRole'],
                                ),
                                userId: actor.userId,
                                actorLabel: actor.actorLabel,
                                organizationId,
                            },
                            tx,
                        );
                    }

                    return updated;
                },
            );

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
        actor?: ActorContext,
    ) {
        try {
            const updatedUser = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const user = await tx.user.findFirst({
                        where: { id: userId, organizationId, deletedAt: null },
                        select: { organizationRole: true },
                    });

                    if (!user) {
                        throw new Error(
                            'User not found or does not belong to this organization',
                        );
                    }

                    const updated = await tx.user.update({
                        where: { id: userId },
                        data: {
                            organizationRole: role,
                            // Set guest expiry when changing to GUEST, clear when promoting
                            guestExpiresAt:
                                role === 'GUEST'
                                    ? new Date(
                                        Date.now() +
                                              3 * 30 * 24 * 60 * 60 * 1000,
                                    )
                                    : null,
                        },
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                            guestExpiresAt: true,
                        },
                    });

                    if (actor && user.organizationRole !== role) {
                        await ActionService.createAction(
                            {
                                type: 'MEMBER_ROLE_CHANGED',
                                entityType: 'ORGANIZATION',
                                entityId: organizationId,
                                changes: {
                                    member: {
                                        from: {
                                            userId,
                                            role: user.organizationRole,
                                        },
                                        to: { userId, role },
                                    },
                                },
                                userId: actor.userId,
                                actorLabel: actor.actorLabel,
                                organizationId,
                            },
                            tx,
                        );
                    }

                    return updated;
                },
            );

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
    static async checkLimit(organizationId: string, type: 'user' | 'document') {
        const org = await prisma.organization.findUnique({
            where: { id: organizationId },
            select: {
                userLimit: true,
                documentLimit: true,
                _count: {
                    select: {
                        users: { where: { deletedAt: null } },
                        documents: true,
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
    }

    // ─── Branding ────────────────────────────────────────────────

    /**
     * Get branding data for an organization
     */
    static async getBranding(organizationId: string) {
        try {
            const org = await prisma.organization.findUnique({
                where: { id: organizationId },
                select: {
                    logoS3Key: true,
                    logoUrl: true,
                    faviconS3Key: true,
                    brandColor: true,
                    accentColor: true,
                },
            });

            if (!org) throw new Error('Organization not found');

            // If we have an S3 key but no cached download URL, generate one
            if (org.logoS3Key && !org.logoUrl) {
                const { url } = await this.getLogoDownloadUrl(organizationId);
                org.logoUrl = url ?? null;
            }

            return org;
        }
        catch (error) {
            logger.error('Error getting organization branding', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Update brand / accent colors
     */
    static async updateBranding(
        organizationId: string,
        params: { brandColor?: string; accentColor?: string },
        actor?: ActorContext,
    ) {
        try {
            const organization = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const previousOrg = await tx.organization.findUnique({
                        where: { id: organizationId },
                        select: {
                            brandColor: true,
                            accentColor: true,
                        },
                    });

                    const updated = await tx.organization.update({
                        where: { id: organizationId },
                        data: {
                            brandColor: params.brandColor,
                            accentColor: params.accentColor,
                        },
                        select: {
                            logoS3Key: true,
                            logoUrl: true,
                            faviconS3Key: true,
                            brandColor: true,
                            accentColor: true,
                        },
                    });

                    if (actor && previousOrg) {
                        const changes = computeChanges(previousOrg, params, [
                            'brandColor',
                            'accentColor',
                        ]);
                        if (changes) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'ORGANIZATION',
                                    entityId: organizationId,
                                    changes,
                                    userId: actor.userId,
                                    actorLabel: actor.actorLabel,
                                    organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return updated;
                },
            );

            logger.info('Updated organization branding', { organizationId });

            return organization;
        }
        catch (error) {
            logger.error('Error updating organization branding', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Generate a signed upload URL for the organization logo and persist the S3 key.
     */
    static async getLogoUploadUrl(organizationId: string, contentType: string) {
        try {
            const ext = contentType.split('/')[1] || 'png';
            const key = `logos/${organizationId}/${randomUUID()}.${ext}`;

            const uploadUrl = await s3Service.getSignedUploadUrl({
                key,
                contentType,
                expiresIn: 600, // 10 minutes
            });

            // Persist the new S3 key (clears any cached logoUrl)
            await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    logoS3Key: key,
                    logoUrl: null,
                },
            });

            logger.info('Generated logo upload URL', {
                organizationId,
                key,
            });

            return { uploadUrl, key };
        }
        catch (error) {
            logger.error('Error generating logo upload URL', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Delete the organization logo from S3 and clear DB fields
     */
    static async deleteLogo(organizationId: string, actor?: ActorContext) {
        try {
            const org = await prisma.organization.findUnique({
                where: { id: organizationId },
                select: { logoS3Key: true },
            });

            if (!org) throw new Error('Organization not found');

            if (org.logoS3Key) {
                await s3Service.deleteFile(org.logoS3Key);
            }

            await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    logoS3Key: null,
                    logoUrl: null,
                },
            });

            if (actor) {
                await ActionService.createAction({
                    type: 'UPDATED',
                    entityType: 'ORGANIZATION',
                    entityId: organizationId,
                    changes: { logo: { from: org.logoS3Key, to: null } },
                    userId: actor.userId,
                    actorLabel: actor.actorLabel,
                    organizationId,
                });
            }

            logger.info('Deleted organization logo', { organizationId });

            return { success: true };
        }
        catch (error) {
            logger.error('Error deleting organization logo', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Return a signed download URL for the organization logo
     */
    static async getLogoDownloadUrl(organizationId: string) {
        try {
            const org = await prisma.organization.findUnique({
                where: { id: organizationId },
                select: { logoS3Key: true },
            });

            if (!org) throw new Error('Organization not found');
            if (!org.logoS3Key) return { url: null };

            const url = await s3Service.getSignedDownloadUrl({
                key: org.logoS3Key,
                expiresIn: 3600,
            });

            // Cache the URL on the org record
            await prisma.organization.update({
                where: { id: organizationId },
                data: { logoUrl: url },
            });

            return { url };
        }
        catch (error) {
            logger.error('Error getting logo download URL', {
                error,
                organizationId,
            });
            throw error;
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
        },
    ) {
        try {
            const organization = await prisma.organization.update({
                where: { id: organizationId },
                data: {
                    userLimit: params.userLimit,
                    documentLimit: params.documentLimit,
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
