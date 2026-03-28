import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import {
    AccessLinkType,
    MembershipRole,
    OrganizationRole,
    Prisma,
} from '@prisma/client';
import { EmailService } from './email.service';
import { OrganizationService } from './organization.service';

export interface CreateMemberAccessLinkParams {
    email: string;
    firstName?: string;
    lastName?: string;
    expiresAt: Date;
    createdById: string;
    organizationId: string;
}

export interface CreateGuestAccessLinkParams {
    email: string;
    expiresAt: Date;
    createdById: string;
    projectId: string;
    organizationId: string;
    workspaceId: string;
}

export interface AcceptAccessLinkParams {
    accessLinkId: string;
    clerkId?: string;
    email: string;
    firstName?: string;
    lastName?: string;
}

export class AccessLinkService {
    /**
     * Create a member access link for an organization
     */
    static async createMemberAccessLink(params: CreateMemberAccessLinkParams) {
        try {
            // Soft-delete any existing active access links for this email
            const deactivatedCount = await prisma.accessLink.updateMany({
                where: {
                    email: params.email,
                    type: AccessLinkType.MEMBER,
                    deletedAt: null,
                },
                data: {
                    deletedAt: new Date(),
                },
            });

            if (deactivatedCount.count > 0) {
                logger.info('Soft-deleted existing member access links', {
                    email: params.email,
                    count: deactivatedCount.count,
                });
            }

            const accessLink = await prisma.accessLink.create({
                data: {
                    type: AccessLinkType.MEMBER,
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                    expiresAt: params.expiresAt,
                    createdById: params.createdById,
                    organizationId: params.organizationId,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organization: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                        },
                    },
                },
            });

            logger.info('Created member access link', {
                accessLinkId: accessLink.id,
                email: params.email,
                organizationId: params.organizationId,
                createdById: params.createdById,
            });

            // Send invitation email
            const inviterName = accessLink.createdBy
                ? `${accessLink.createdBy.firstName || ''} ${accessLink.createdBy.lastName || ''}`.trim()
                : undefined;

            const organizationName = accessLink.createdBy?.organization?.name;

            await EmailService.sendAccessLinkEmail({
                email: params.email,
                accessLinkId: accessLink.id,
                type: 'MEMBER',
                inviterName: inviterName || undefined,
                organizationName,
            });

            return accessLink;
        }
        catch (error) {
            logger.error('Error creating member access link', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Create a guest access link for a project
     */
    static async createGuestAccessLink(params: CreateGuestAccessLinkParams) {
        try {
            // Soft-delete any existing active access links for this email and project
            const deactivatedCount = await prisma.accessLink.updateMany({
                where: {
                    email: params.email,
                    type: AccessLinkType.GUEST,
                    projectId: params.projectId,
                    deletedAt: null,
                },
                data: {
                    deletedAt: new Date(),
                },
            });

            if (deactivatedCount.count > 0) {
                logger.info('Soft-deleted existing guest access links', {
                    email: params.email,
                    projectId: params.projectId,
                    count: deactivatedCount.count,
                });
            }

            const accessLink = await prisma.accessLink.create({
                data: {
                    type: AccessLinkType.GUEST,
                    email: params.email,
                    expiresAt: params.expiresAt,
                    createdById: params.createdById,
                    projectId: params.projectId,
                    organizationId: params.organizationId,
                    workspaceId: params.workspaceId,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    project: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
                },
            });

            logger.info('Created guest access link', {
                accessLinkId: accessLink.id,
                email: params.email,
                projectId: params.projectId,
                createdById: params.createdById,
            });

            // Send invitation email
            const inviterName = accessLink.createdBy
                ? `${accessLink.createdBy.firstName || ''} ${accessLink.createdBy.lastName || ''}`.trim()
                : undefined;

            await EmailService.sendAccessLinkEmail({
                email: params.email,
                accessLinkId: accessLink.id,
                type: 'GUEST',
                inviterName: inviterName || undefined,
                projectName: accessLink.project?.name,
            });

            return accessLink;
        }
        catch (error) {
            logger.error('Error creating guest access link', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Archive (soft-delete) an access link
     */
    static async archiveAccessLink(accessLinkId: string) {
        try {
            const accessLink = await prisma.accessLink.update({
                where: { id: accessLinkId },
                data: { deletedAt: new Date() },
            });

            logger.info('Archived access link', { accessLinkId });

            return accessLink;
        }
        catch (error) {
            logger.error('Error archiving access link', {
                error,
                accessLinkId,
            });
            throw error;
        }
    }

    /**
     * Get access link by ID
     */
    static async getAccessLinkById(accessLinkId: string) {
        try {
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: accessLinkId },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    project: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
                },
            });

            return accessLink;
        }
        catch (error) {
            logger.error('Error getting access link', { error, accessLinkId });
            throw error;
        }
    }

    /**
     * List access links for an organization
     */
    static async listOrganizationAccessLinks(
        organizationId: string,
        filters?: {
            type?: 'MEMBER' | 'GUEST';
            status?: 'pending' | 'accepted' | 'expired' | 'archived';
        },
    ) {
        try {
            const now = new Date();
            const where: Prisma.AccessLinkWhereInput = { organizationId };

            if (filters?.type) {
                where.type = filters.type as AccessLinkType;
            }

            if (filters?.status) {
                switch (filters.status) {
                case 'pending':
                    where.deletedAt = null;
                    where.accessedAt = null;
                    where.expiresAt = { gt: now };
                    break;
                case 'accepted':
                    where.accessedAt = { not: null };
                    break;
                case 'expired':
                    where.deletedAt = null;
                    where.accessedAt = null;
                    where.expiresAt = { lt: now };
                    break;
                case 'archived':
                    where.deletedAt = { not: null };
                    where.accessedAt = null;
                    break;
                }
            }

            const accessLinks = await prisma.accessLink.findMany({
                where,
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    usedBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
                orderBy: { createdAt: 'desc' },
            });

            // Derive status for each link
            return accessLinks.map((link) => {
                let status: 'pending' | 'accepted' | 'expired' | 'archived';
                if (link.accessedAt) {
                    status = 'accepted';
                }
                else if (link.deletedAt) {
                    status = 'archived';
                }
                else if (link.expiresAt && link.expiresAt < now) {
                    status = 'expired';
                }
                else {
                    status = 'pending';
                }
                return { ...link, status };
            });
        }
        catch (error) {
            logger.error('Error listing organization access links', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * List access links for a project
     */
    static async listProjectAccessLinks(
        projectId: string,
        filters?: { status?: 'pending' | 'accepted' | 'expired' | 'archived' },
    ) {
        try {
            const now = new Date();
            const where: Prisma.AccessLinkWhereInput = { projectId };

            if (filters?.status) {
                switch (filters.status) {
                case 'pending':
                    where.deletedAt = null;
                    where.accessedAt = null;
                    where.expiresAt = { gt: now };
                    break;
                case 'accepted':
                    where.accessedAt = { not: null };
                    break;
                case 'expired':
                    where.deletedAt = null;
                    where.accessedAt = null;
                    where.expiresAt = { lt: now };
                    break;
                case 'archived':
                    where.deletedAt = { not: null };
                    where.accessedAt = null;
                    break;
                }
            }

            const accessLinks = await prisma.accessLink.findMany({
                where,
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    usedBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
                orderBy: { createdAt: 'desc' },
            });

            return accessLinks.map((link) => {
                let status: 'pending' | 'accepted' | 'expired' | 'archived';
                if (link.accessedAt) {
                    status = 'accepted';
                }
                else if (link.deletedAt) {
                    status = 'archived';
                }
                else if (link.expiresAt && link.expiresAt < now) {
                    status = 'expired';
                }
                else {
                    status = 'pending';
                }
                return { ...link, status };
            });
        }
        catch (error) {
            logger.error('Error listing project access links', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Resend an access link invitation email
     */
    static async resendAccessLink(accessLinkId: string) {
        try {
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: accessLinkId },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organization: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                        },
                    },
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
            });

            if (!accessLink) {
                throw new Error('Access link not found');
            }

            if (accessLink.deletedAt) {
                throw new Error('Access link has been archived');
            }

            if (accessLink.accessedAt) {
                throw new Error('Access link has already been used');
            }

            if (accessLink.expiresAt && accessLink.expiresAt < new Date()) {
                throw new Error('Access link has expired');
            }

            const inviterName = accessLink.createdBy
                ? `${accessLink.createdBy.firstName || ''} ${accessLink.createdBy.lastName || ''}`.trim()
                : undefined;

            await EmailService.sendAccessLinkEmail({
                email: accessLink.email,
                accessLinkId: accessLink.id,
                type: accessLink.type,
                inviterName: inviterName || undefined,
                projectName: accessLink.project?.name,
                organizationName: accessLink.createdBy?.organization?.name,
            });

            logger.info('Resent access link email', { accessLinkId });

            return accessLink;
        }
        catch (error) {
            logger.error('Error resending access link', {
                error,
                accessLinkId,
            });
            throw error;
        }
    }

    /**
     * Validate and accept a guest access link
     * Creates a user and assigns ProjectMembership (GUEST) + WorkspaceMembership (GUEST)
     */
    static async acceptGuestAccessLink(params: AcceptAccessLinkParams) {
        try {
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: params.accessLinkId },
                include: {
                    project: {
                        select: {
                            id: true,
                            organizationId: true,
                            workspaceId: true,
                        },
                    },
                },
            });

            if (!accessLink) {
                throw new Error('Access link not found');
            }

            if (accessLink.deletedAt) {
                throw new Error('Access link is not active');
            }

            if (accessLink.type !== AccessLinkType.GUEST) {
                throw new Error('Invalid access link type');
            }

            if (new Date() > accessLink.expiresAt) {
                throw new Error('Access link has expired');
            }

            if (accessLink.email !== params.email) {
                throw new Error('Email does not match access link');
            }

            if (!accessLink.projectId || !accessLink.project) {
                throw new Error('Access link is not associated with a project');
            }

            const organizationId = accessLink.project.organizationId;
            const workspaceId = accessLink.project.workspaceId;

            // Generate a temporary Clerk ID if not provided
            const tempClerkId =
                params.clerkId || `temp_${Date.now()}_${Math.random()}`;

            const result = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Create or update the user
                    const user = await tx.user.upsert({
                        where: { email: params.email },
                        update: {
                            clerkId: params.clerkId || tempClerkId,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            deletedAt: null,
                        },
                        create: {
                            clerkId: params.clerkId || tempClerkId,
                            email: params.email,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            organizationId,
                            organizationRole: OrganizationRole.MEMBER,
                        },
                    });

                    // Create ProjectMembership (GUEST)
                    await tx.projectMembership.upsert({
                        where: {
                            userId_projectId: {
                                userId: user.id,
                                projectId: accessLink.projectId!,
                            },
                        },
                        update: { role: MembershipRole.GUEST },
                        create: {
                            userId: user.id,
                            projectId: accessLink.projectId!,
                            role: MembershipRole.GUEST,
                        },
                    });

                    // Create WorkspaceMembership (GUEST) if project has a workspace
                    if (workspaceId) {
                        await tx.workspaceMembership.upsert({
                            where: {
                                userId_workspaceId: {
                                    userId: user.id,
                                    workspaceId,
                                },
                            },
                            update: {},
                            create: {
                                userId: user.id,
                                workspaceId,
                                role: MembershipRole.GUEST,
                            },
                        });
                    }

                    // Mark access link as used
                    await tx.accessLink.update({
                        where: { id: params.accessLinkId },
                        data: {
                            accessedAt: new Date(),
                            deletedAt: new Date(),
                            usedById: user.id,
                        },
                    });

                    return { user };
                },
            );

            logger.info('Guest access link accepted', {
                accessLinkId: params.accessLinkId,
                userId: result.user.id,
                projectId: accessLink.projectId,
            });

            return result;
        }
        catch (error) {
            logger.error('Error accepting guest access link', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Validate and accept a member access link
     * Creates a user with organizationRole = MEMBER
     */
    static async acceptMemberAccessLink(params: AcceptAccessLinkParams) {
        try {
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: params.accessLinkId },
                include: {
                    createdBy: {
                        select: {
                            organizationId: true,
                        },
                    },
                },
            });

            if (!accessLink) {
                throw new Error('Access link not found');
            }

            if (accessLink.deletedAt) {
                throw new Error('Access link is not active');
            }

            if (accessLink.type !== AccessLinkType.MEMBER) {
                throw new Error('Invalid access link type');
            }

            if (new Date() > accessLink.expiresAt) {
                throw new Error('Access link has expired');
            }

            if (accessLink.email !== params.email) {
                throw new Error('Email does not match access link');
            }

            const organizationId =
                accessLink.organizationId ||
                accessLink.createdBy.organizationId;

            if (!organizationId) {
                throw new Error(
                    'Unable to determine organization for member link',
                );
            }

            // Use stored name from invite as fallback if not provided by acceptee
            const firstName =
                params.firstName || accessLink.firstName || undefined;
            const lastName =
                params.lastName || accessLink.lastName || undefined;

            // Check user limit before creating
            await OrganizationService.checkLimit(organizationId, 'user');

            // Generate a temporary Clerk ID if not provided
            const tempClerkId =
                params.clerkId || `temp_${Date.now()}_${Math.random()}`;

            const result = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Create or update the user
                    const user = await tx.user.upsert({
                        where: { email: params.email },
                        update: {
                            clerkId: params.clerkId || tempClerkId,
                            firstName,
                            lastName,
                            deletedAt: null,
                            organizationId,
                            organizationRole: OrganizationRole.MEMBER,
                        },
                        create: {
                            clerkId: params.clerkId || tempClerkId,
                            email: params.email,
                            firstName,
                            lastName,
                            organizationId,
                            organizationRole: OrganizationRole.MEMBER,
                        },
                    });

                    // Mark access link as used
                    await tx.accessLink.update({
                        where: { id: params.accessLinkId },
                        data: {
                            accessedAt: new Date(),
                            deletedAt: new Date(),
                            usedById: user.id,
                        },
                    });

                    return { user };
                },
            );

            logger.info('Member access link accepted', {
                accessLinkId: params.accessLinkId,
                userId: result.user.id,
                organizationId,
            });

            return result;
        }
        catch (error) {
            logger.error('Error accepting member access link', {
                error,
                params,
            });
            throw error;
        }
    }
}
