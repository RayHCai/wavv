import {
    GuestRequestStatus,
    MembershipRole,
    OrganizationRole,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateGuestRequestParams {
    email: string;
    firstName?: string;
    lastName?: string;
    projectId: string;
    organizationId: string;
    requestedById: string;
    note?: string;
    expiresAt?: Date;
}

const GUEST_REQUEST_INCLUDE = {
    project: {
        select: { id: true, name: true, slug: true },
    },
    requestedBy: {
        select: { id: true, firstName: true, lastName: true, email: true },
    },
    reviewedBy: {
        select: { id: true, firstName: true, lastName: true, email: true },
    },
};

export class GuestRequestService {
    static async createGuestRequest(params: CreateGuestRequestParams) {
        const guestRequest = await prisma.guestRequest.create({
            data: {
                email: params.email.trim().toLowerCase(),
                firstName: params.firstName,
                lastName: params.lastName,
                projectId: params.projectId,
                organizationId: params.organizationId,
                requestedById: params.requestedById,
                note: params.note,
                expiresAt: params.expiresAt,
            },
            include: GUEST_REQUEST_INCLUDE,
        });

        logger.info('Guest request created', {
            id: guestRequest.id,
            email: guestRequest.email,
            projectId: guestRequest.projectId,
        });

        return guestRequest;
    }

    static async getGuestRequests(
        organizationId: string,
        status?: GuestRequestStatus,
    ) {
        return prisma.guestRequest.findMany({
            where: {
                organizationId,
                ...(status ? { status } : {}),
            },
            include: GUEST_REQUEST_INCLUDE,
            orderBy: { createdAt: 'desc' },
        });
    }

    static async getGuestRequestById(id: string) {
        return prisma.guestRequest.findUnique({
            where: { id },
            include: GUEST_REQUEST_INCLUDE,
        });
    }

    static async approveGuestRequest(requestId: string, reviewedById: string) {
        const guestRequest = await prisma.guestRequest.findUnique({
            where: { id: requestId },
        });

        if (!guestRequest) {
            throw new Error('Guest request not found');
        }

        if (guestRequest.status !== 'PENDING') {
            throw new Error('Guest request has already been processed');
        }

        // Default expiry: 3 months from now
        const expiresAt =
            guestRequest.expiresAt ??
            new Date(Date.now() + 3 * 30 * 24 * 60 * 60 * 1000);

        // Find or create the guest user
        let user = await prisma.user.findFirst({
            where: {
                email: guestRequest.email,
                organizationId: guestRequest.organizationId,
                deletedAt: null,
            },
        });

        if (!user) {
            user = await prisma.user.create({
                data: {
                    email: guestRequest.email,
                    clerkId: `pending_${guestRequest.email}_${Date.now()}`,
                    firstName: guestRequest.firstName ?? '',
                    lastName: guestRequest.lastName ?? '',
                    organizationId: guestRequest.organizationId,
                    organizationRole: OrganizationRole.GUEST,
                    guestExpiresAt: expiresAt,
                },
            });
        }
        else {
            if (
                user.organizationRole !== 'ADMIN' &&
                user.organizationRole !== 'MEMBER'
            ) {
                await prisma.user.update({
                    where: { id: user.id },
                    data: {
                        organizationRole: OrganizationRole.GUEST,
                        guestExpiresAt: expiresAt,
                    },
                });
            }
        }

        // Create project membership as GUEST
        await prisma.projectMembership.upsert({
            where: {
                userId_projectId: {
                    userId: user.id,
                    projectId: guestRequest.projectId,
                },
            },
            update: { role: MembershipRole.GUEST },
            create: {
                userId: user.id,
                projectId: guestRequest.projectId,
                role: MembershipRole.GUEST,
            },
        });

        // Also add workspace membership if project has a workspace
        const project = await prisma.project.findUnique({
            where: { id: guestRequest.projectId },
            select: { workspaceId: true },
        });

        if (project?.workspaceId) {
            await prisma.workspaceMembership.upsert({
                where: {
                    userId_workspaceId: {
                        userId: user.id,
                        workspaceId: project.workspaceId,
                    },
                },
                update: {},
                create: {
                    userId: user.id,
                    workspaceId: project.workspaceId,
                    role: MembershipRole.GUEST,
                },
            });
        }

        // Update the request status
        const updatedRequest = await prisma.guestRequest.update({
            where: { id: requestId },
            data: {
                status: GuestRequestStatus.APPROVED,
                reviewedById,
                reviewedAt: new Date(),
                expiresAt,
            },
            include: GUEST_REQUEST_INCLUDE,
        });

        logger.info('Guest request approved', {
            requestId,
            userId: user.id,
            email: guestRequest.email,
            projectId: guestRequest.projectId,
        });

        return updatedRequest;
    }

    static async rejectGuestRequest(requestId: string, reviewedById: string) {
        const guestRequest = await prisma.guestRequest.findUnique({
            where: { id: requestId },
        });

        if (!guestRequest) {
            throw new Error('Guest request not found');
        }

        if (guestRequest.status !== 'PENDING') {
            throw new Error('Guest request has already been processed');
        }

        const updatedRequest = await prisma.guestRequest.update({
            where: { id: requestId },
            data: {
                status: GuestRequestStatus.REJECTED,
                reviewedById,
                reviewedAt: new Date(),
            },
            include: GUEST_REQUEST_INCLUDE,
        });

        logger.info('Guest request rejected', {
            requestId,
            email: guestRequest.email,
        });

        return updatedRequest;
    }
}
