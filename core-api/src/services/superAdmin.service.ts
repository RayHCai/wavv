import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface ListOrganizationsParams {
    page?: number;
    limit?: number;
    search?: string;
    active?: boolean;
}

export interface UpdateOrganizationParams {
    active?: boolean;
    userLimit?: number | null;
    documentLimit?: number | null;
    chatLimit?: number | null;
    name?: string;
}

export class SuperAdminService {
    /**
     * Paginated list of all organizations with aggregate counts.
     */
    static async listOrganizations(params: ListOrganizationsParams) {
        const page = Math.max(params.page ?? 1, 1);
        const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
        const skip = (page - 1) * limit;

        try {
            const where: Record<string, any> = {};

            if (params.search) {
                where.OR = [
                    { name: { contains: params.search, mode: 'insensitive' } },
                    { id: { contains: params.search } },
                    {
                        slug: {
                            contains: params.search,
                            mode: 'insensitive',
                        },
                    },
                ];
            }

            if (params.active !== undefined) {
                where.active = params.active;
            }

            const [organizations, total] = await Promise.all([
                prisma.organization.findMany({
                    where,
                    select: {
                        id: true,
                        name: true,
                        slug: true,
                        active: true,
                        industry: true,
                        size: true,
                        createdAt: true,
                        updatedAt: true,
                        userLimit: true,
                        documentLimit: true,
                        chatLimit: true,
                        _count: {
                            select: {
                                users: { where: { deletedAt: null } },
                                documents: { where: { deletedAt: null } },
                                projects: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.organization.count({ where }),
            ]);

            return { organizations, total, page, limit };
        }
        catch (error) {
            logger.error('SuperAdmin: Error listing organizations', { error });
            throw error;
        }
    }

    /**
     * Full detail for a single organization including members, branding, limits, and counts.
     */
    static async getOrganizationDetail(organizationId: string) {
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
                            isSuperAdmin: true,
                            createdAt: true,
                            guestExpiresAt: true,
                        },
                        orderBy: { createdAt: 'asc' },
                    },
                    subscription: {
                        select: {
                            id: true,
                            plan: true,
                            status: true,
                            externalId: true,
                            createdAt: true,
                        },
                    },
                    _count: {
                        select: {
                            users: { where: { deletedAt: null } },
                            documents: { where: { deletedAt: null } },
                            projects: true,
                            workspaces: true,
                            chatConversations: true,
                            serviceJobs: true,
                            agentTasks: true,
                        },
                    },
                },
            });

            return organization;
        }
        catch (error) {
            logger.error('SuperAdmin: Error getting organization detail', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Update organization settings (name, active status, limits).
     */
    static async updateOrganization(
        organizationId: string,
        data: UpdateOrganizationParams,
    ) {
        try {
            const updateData: Record<string, any> = {};

            if (data.active !== undefined) updateData.active = data.active;
            if (data.name !== undefined) updateData.name = data.name;
            if (data.userLimit !== undefined)
                updateData.userLimit = data.userLimit;
            if (data.documentLimit !== undefined)
                updateData.documentLimit = data.documentLimit;
            if (data.chatLimit !== undefined)
                updateData.chatLimit = data.chatLimit;

            const organization = await prisma.organization.update({
                where: { id: organizationId },
                data: updateData,
                include: {
                    _count: {
                        select: {
                            users: { where: { deletedAt: null } },
                            documents: { where: { deletedAt: null } },
                            projects: true,
                        },
                    },
                },
            });

            logger.info('SuperAdmin: Updated organization', {
                organizationId,
                updates: Object.keys(updateData),
            });

            return organization;
        }
        catch (error) {
            logger.error('SuperAdmin: Error updating organization', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Create a new organization.
     */
    static async createOrganization(data: { name: string; slug?: string }) {
        try {
            const slug =
                data.slug ||
                `${data.name
                    .toLowerCase()
                    .replace(/[^a-z0-9]/g, '-')
                    .replace(
                        /-+/g,
                        '-',
                    )}-${Math.random().toString(36).slice(2, 8)}`;

            const org = await prisma.organization.create({
                data: { name: data.name, slug },
                include: {
                    _count: {
                        select: {
                            users: true,
                            documents: true,
                            projects: true,
                            chatConversations: true,
                        },
                    },
                },
            });

            logger.info('SuperAdmin: Created organization', {
                organizationId: org.id,
                name: data.name,
                slug,
            });

            return org;
        }
        catch (error) {
            logger.error('SuperAdmin: Error creating organization', {
                error,
                name: data.name,
            });
            throw error;
        }
    }

    /**
     * Aggregate platform-wide statistics.
     */
    static async getPlatformStats() {
        try {
            const [
                totalOrganizations,
                activeOrganizations,
                totalUsers,
                totalDocuments,
                totalProjects,
            ] = await Promise.all([
                prisma.organization.count(),
                prisma.organization.count({ where: { active: true } }),
                prisma.user.count({ where: { deletedAt: null } }),
                prisma.document.count({ where: { deletedAt: null } }),
                prisma.project.count(),
            ]);

            return {
                totalOrganizations,
                activeOrganizations,
                totalUsers,
                totalDocuments,
                totalProjects,
            };
        }
        catch (error) {
            logger.error('SuperAdmin: Error getting platform stats', {
                error,
            });
            throw error;
        }
    }

    /**
     * List all users with `isSuperAdmin: true`.
     */
    static async listSuperAdmins() {
        try {
            const admins = await prisma.user.findMany({
                where: { isSuperAdmin: true, deletedAt: null },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    clerkId: true,
                    organizationId: true,
                    organizationRole: true,
                    createdAt: true,
                    organization: {
                        select: { id: true, name: true },
                    },
                },
                orderBy: { createdAt: 'asc' },
            });

            return admins;
        }
        catch (error) {
            logger.error('SuperAdmin: Error listing super admins', { error });
            throw error;
        }
    }

    /**
     * Toggle super-admin status for a user.
     */
    static async setSuperAdmin(userId: string, isSuperAdmin: boolean) {
        try {
            const user = await prisma.user.update({
                where: { id: userId },
                data: { isSuperAdmin },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    isSuperAdmin: true,
                    organizationId: true,
                    organization: {
                        select: { id: true, name: true },
                    },
                },
            });

            logger.info('SuperAdmin: Updated super admin status', {
                userId,
                isSuperAdmin,
            });

            return user;
        }
        catch (error) {
            logger.error('SuperAdmin: Error setting super admin', {
                error,
                userId,
            });
            throw error;
        }
    }
}
