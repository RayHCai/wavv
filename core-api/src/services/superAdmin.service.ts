import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface ListOrganizationsParams {
    page?: number;
    limit?: number;
    search?: string;
    active?: boolean;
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
                            agentTasks: true,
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
}
