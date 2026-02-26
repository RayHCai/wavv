import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { AccessLinkType, Prisma } from '@prisma/client';
import { EmailService } from './email.service';

export interface CreateMemberAccessLinkParams {
    email?: string;
    expiresAt: Date;
    createdById: string;
    organizationId: string;
}

export interface CreateGuestAccessLinkParams {
    email?: string;
    expiresAt: Date;
    createdById: string;
    projectId: string;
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
            // Deactivate any existing active access links for this email
            if (params.email) {
                const deactivatedCount = await prisma.accessLink.updateMany({
                    where: {
                        email: params.email,
                        type: AccessLinkType.MEMBER,
                        active: true,
                    },
                    data: {
                        active: false,
                    },
                });

                if (deactivatedCount.count > 0) {
                    logger.info('Deactivated existing member access links', {
                        email: params.email,
                        count: deactivatedCount.count,
                    });
                }
            }

            const accessLink = await prisma.accessLink.create({
                data: {
                    type: AccessLinkType.MEMBER,
                    email: params.email,
                    expiresAt: params.expiresAt,
                    createdById: params.createdById,
                    active: true,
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

            // Send invitation email if email is provided
            if (params.email) {
                const inviterName = accessLink.createdBy
                    ? `${accessLink.createdBy.firstName || ''} ${accessLink.createdBy.lastName || ''}`.trim()
                    : undefined;

                const organizationName =
                    accessLink.createdBy?.organization?.name;

                await EmailService.sendAccessLinkEmail({
                    email: params.email,
                    accessLinkId: accessLink.id,
                    type: 'MEMBER',
                    inviterName: inviterName || undefined,
                    organizationName,
                });
            }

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
            // Deactivate any existing active access links for this email and project
            if (params.email) {
                const deactivatedCount = await prisma.accessLink.updateMany({
                    where: {
                        email: params.email,
                        type: AccessLinkType.GUEST,
                        projectId: params.projectId,
                        active: true,
                    },
                    data: {
                        active: false,
                    },
                });

                if (deactivatedCount.count > 0) {
                    logger.info('Deactivated existing guest access links', {
                        email: params.email,
                        projectId: params.projectId,
                        count: deactivatedCount.count,
                    });
                }
            }

            const accessLink = await prisma.accessLink.create({
                data: {
                    type: AccessLinkType.GUEST,
                    email: params.email,
                    expiresAt: params.expiresAt,
                    createdById: params.createdById,
                    projectId: params.projectId,
                    active: true,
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

            // Send invitation email if email is provided
            if (params.email) {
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
            }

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
     * Archive (deactivate) an access link
     */
    static async archiveAccessLink(accessLinkId: string) {
        try {
            const accessLink = await prisma.accessLink.update({
                where: { id: accessLinkId },
                data: { active: false },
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
     * Validate and accept a guest access link
     * Creates a temporary user and assigns ProjectGuest role
     */
    static async acceptGuestAccessLink(params: AcceptAccessLinkParams) {
        try {
            // Get the access link
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: params.accessLinkId },
                include: {
                    project: {
                        include: {
                            workspace: {
                                include: {
                                    owners: true,
                                },
                            },
                        },
                    },
                },
            });

            if (!accessLink) {
                throw new Error('Access link not found');
            }

            if (!accessLink.active) {
                throw new Error('Access link is not active');
            }

            if (accessLink.type !== AccessLinkType.GUEST) {
                throw new Error('Invalid access link type');
            }

            if (new Date() > accessLink.expiresAt) {
                throw new Error('Access link has expired');
            }

            if (accessLink.email && accessLink.email !== params.email) {
                throw new Error('Email does not match access link');
            }

            if (!accessLink.projectId) {
                throw new Error('Access link is not associated with a project');
            }

            // Get the organization from the project's workspace
            const project = await prisma.project.findUnique({
                where: { id: accessLink.projectId },
                include: {
                    workspace: {
                        include: {
                            owners: {
                                include: {
                                    organization: true,
                                },
                            },
                        },
                    },
                },
            });

            if (!project) {
                throw new Error('Project not found');
            }

            // Find organization from workspace owners
            const organizationId = project.workspace?.owners[0]?.organizationId;

            if (!organizationId) {
                throw new Error('Unable to determine organization for project');
            }

            // Find the ProjectGuest role
            const projectGuestRole = await prisma.role.findFirst({
                where: { name: 'Project Guest' },
            });

            if (!projectGuestRole) {
                throw new Error(
                    'Project Guest role not found. Please run the seed script.',
                );
            }

            // Generate a temporary Clerk ID if not provided
            const tempClerkId =
                params.clerkId || `temp_${Date.now()}_${Math.random()}`;

            // Create user and role assignment in a transaction
            const result = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Create or update the user
                    const user = await tx.user.upsert({
                        where: { email: params.email },
                        update: {
                            clerkId: params.clerkId || tempClerkId,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            active: true,
                            organizationId,
                            hasCompletedOnboarding: true,
                        },
                        create: {
                            clerkId: params.clerkId || tempClerkId,
                            email: params.email,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            active: true,
                            organizationId,
                            hasCompletedOnboarding: true,
                        },
                    });

                    // Create role assignment for ProjectGuest on this project
                    const roleAssignment = await tx.roleAssignment.create({
                        data: {
                            roleId: projectGuestRole.id,
                            userId: user.id,
                            projectId: accessLink.projectId!,
                        },
                    });

                    // Update access link with accessed timestamp and deactivate it
                    await tx.accessLink.update({
                        where: { id: params.accessLinkId },
                        data: { accessedAt: new Date(), active: false },
                    });

                    return { user, roleAssignment };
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
     * Creates a temporary user and assigns OrganizationMember role
     */
    static async acceptMemberAccessLink(params: AcceptAccessLinkParams) {
        try {
            // Get the access link
            const accessLink = await prisma.accessLink.findUnique({
                where: { id: params.accessLinkId },
                include: {
                    createdBy: {
                        include: {
                            organization: true,
                        },
                    },
                },
            });

            if (!accessLink) {
                throw new Error('Access link not found');
            }

            if (!accessLink.active) {
                throw new Error('Access link is not active');
            }

            if (accessLink.type !== AccessLinkType.MEMBER) {
                throw new Error('Invalid access link type');
            }

            if (new Date() > accessLink.expiresAt) {
                throw new Error('Access link has expired');
            }

            if (accessLink.email && accessLink.email !== params.email) {
                throw new Error('Email does not match access link');
            }

            const organizationId = accessLink.createdBy.organizationId;

            if (!organizationId) {
                throw new Error(
                    'Unable to determine organization for member link',
                );
            }

            // Find the OrganizationMember role
            const organizationMemberRole = await prisma.role.findFirst({
                where: { name: 'Organization Member' },
            });

            if (!organizationMemberRole) {
                throw new Error(
                    'Organization Member role not found. Please run the seed script.',
                );
            }

            // Generate a temporary Clerk ID if not provided
            const tempClerkId =
                params.clerkId || `temp_${Date.now()}_${Math.random()}`;

            // Create user and role assignment in a transaction
            const result = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Create or update the user
                    const user = await tx.user.upsert({
                        where: { email: params.email },
                        update: {
                            clerkId: params.clerkId || tempClerkId,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            active: true,
                            organizationId,
                            hasCompletedOnboarding: true,
                        },
                        create: {
                            clerkId: params.clerkId || tempClerkId,
                            email: params.email,
                            firstName: params.firstName,
                            lastName: params.lastName,
                            active: true,
                            organizationId,
                            hasCompletedOnboarding: true,
                        },
                    });

                    // Create role assignment for OrganizationMember
                    const roleAssignment = await tx.roleAssignment.create({
                        data: {
                            roleId: organizationMemberRole.id,
                            userId: user.id,
                            organizationId,
                        },
                    });

                    // Update access link with accessed timestamp and deactivate it
                    await tx.accessLink.update({
                        where: { id: params.accessLinkId },
                        data: { accessedAt: new Date(), active: false },
                    });

                    return { user, roleAssignment };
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
