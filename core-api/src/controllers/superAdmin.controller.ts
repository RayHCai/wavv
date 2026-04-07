import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { SuperAdminService } from '@/services/superAdmin.service';
import { UserService } from '@/services/user.service';

export class SuperAdminController {
    /**
     * GET /api/v1/admin/organizations
     * Paginated list of all organizations with counts.
     */
    static async listOrganizations(req: ServiceAuthRequest, res: Response) {
        try {
            const page = parseInt((req.query.page as string) || '1', 10);
            const limit = parseInt((req.query.limit as string) || '20', 10);
            const search = (req.query.search as string) || undefined;
            const active =
                req.query.active !== undefined
                    ? req.query.active === 'true'
                    : undefined;

            const result = await SuperAdminService.listOrganizations({
                page,
                limit,
                search,
                active,
            });

            return ResponseUtil.success(res, result.organizations, 200, {
                pagination: {
                    page: result.page,
                    limit: result.limit,
                    total: result.total,
                    totalPages: Math.ceil(result.total / result.limit),
                },
            });
        }
        catch (error) {
            logger.error('SuperAdmin: listOrganizations error', { error });
            return ResponseUtil.error(res, 'Failed to list organizations', 500);
        }
    }

    /**
     * GET /api/v1/admin/organizations/:organizationId
     * Full detail for a single organization.
     */
    static async getOrganizationDetail(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;
            const organization =
                await SuperAdminService.getOrganizationDetail(organizationId);

            if (!organization) {
                return ResponseUtil.error(
                    res,
                    'Organization not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            logger.error('SuperAdmin: getOrganizationDetail error', { error });
            return ResponseUtil.error(res, 'Failed to fetch organization', 500);
        }
    }

    /**
     * PATCH /api/v1/admin/organizations/:organizationId
     * Update organization settings.
     */
    static async updateOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;
            const { active, userLimit, documentLimit, chatLimit, name } =
                req.body;

            const organization = await SuperAdminService.updateOrganization(
                organizationId,
                {
                    active,
                    userLimit,
                    documentLimit,
                    chatLimit,
                    name,
                },
            );

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            logger.error('SuperAdmin: updateOrganization error', { error });
            return ResponseUtil.error(
                res,
                'Failed to update organization',
                500,
            );
        }
    }

    /**
     * POST /api/v1/admin/organizations
     * Create a new organization.
     */
    static async createOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            const { name } = req.body;

            if (!name || typeof name !== 'string' || !name.trim()) {
                return ResponseUtil.error(
                    res,
                    'Organization name is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const organization = await SuperAdminService.createOrganization({
                name: name.trim(),
            });

            return ResponseUtil.success(res, organization, 201);
        }
        catch (error) {
            logger.error('SuperAdmin: createOrganization error', { error });
            return ResponseUtil.error(
                res,
                'Failed to create organization',
                500,
            );
        }
    }

    /**
     * GET /api/v1/admin/stats
     * Platform-wide aggregate statistics.
     */
    static async getPlatformStats(_req: ServiceAuthRequest, res: Response) {
        try {
            const stats = await SuperAdminService.getPlatformStats();
            return ResponseUtil.success(res, stats);
        }
        catch (error) {
            logger.error('SuperAdmin: getPlatformStats error', { error });
            return ResponseUtil.error(
                res,
                'Failed to fetch platform stats',
                500,
            );
        }
    }

    /**
     * GET /api/v1/admin/admins
     * List all super admins.
     */
    static async listSuperAdmins(_req: ServiceAuthRequest, res: Response) {
        try {
            const admins = await SuperAdminService.listSuperAdmins();
            return ResponseUtil.success(res, admins);
        }
        catch (error) {
            logger.error('SuperAdmin: listSuperAdmins error', { error });
            return ResponseUtil.error(res, 'Failed to list super admins', 500);
        }
    }

    /**
     * POST /api/v1/admin/organizations/:organizationId/users
     * Add a user to an organization.
     */
    static async addUserToOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;
            const { email, firstName, lastName, role } = req.body;

            if (!email || typeof email !== 'string' || !email.trim()) {
                return ResponseUtil.error(
                    res,
                    'Email is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (role && !['ADMIN', 'MEMBER'].includes(role)) {
                return ResponseUtil.error(
                    res,
                    'Role must be ADMIN or MEMBER',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await SuperAdminService.addUserToOrganization(
                organizationId,
                {
                    email: email.trim().toLowerCase(),
                    firstName: firstName?.trim(),
                    lastName: lastName?.trim(),
                    role,
                },
            );

            return ResponseUtil.success(res, user, 201);
        }
        catch (error: any) {
            if (error?.statusCode === 409) {
                return ResponseUtil.error(res, error.message, 409, 'CONFLICT');
            }
            logger.error('SuperAdmin: addUserToOrganization error', { error });
            return ResponseUtil.error(
                res,
                'Failed to add user to organization',
                500,
            );
        }
    }

    /**
     * POST /api/v1/admin/organizations/:organizationId/access-links
     * Create a member access link for any organization.
     */
    static async createAccessLink(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;
            const { email, firstName, lastName } = req.body;

            if (!email || typeof email !== 'string' || !email.includes('@')) {
                return ResponseUtil.error(
                    res,
                    'Valid email is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const accessLink = await SuperAdminService.createAccessLink(
                organizationId,
                {
                    email: email.trim().toLowerCase(),
                    firstName: firstName?.trim(),
                    lastName: lastName?.trim(),
                },
                user.id,
            );

            return ResponseUtil.success(res, accessLink, 201);
        }
        catch (error: any) {
            if (error?.statusCode === 404) {
                return ResponseUtil.error(res, error.message, 404, 'NOT_FOUND');
            }
            logger.error('SuperAdmin: createAccessLink error', { error });
            return ResponseUtil.error(res, 'Failed to create access link', 500);
        }
    }

    /**
     * PATCH /api/v1/admin/admins/:userId
     * Toggle super-admin status for a user.
     */
    static async setSuperAdmin(req: ServiceAuthRequest, res: Response) {
        try {
            const { userId } = req.params;
            const { isSuperAdmin } = req.body;

            if (typeof isSuperAdmin !== 'boolean') {
                return ResponseUtil.error(
                    res,
                    'isSuperAdmin must be a boolean',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await SuperAdminService.setSuperAdmin(
                userId,
                isSuperAdmin,
            );

            return ResponseUtil.success(res, user);
        }
        catch (error) {
            logger.error('SuperAdmin: setSuperAdmin error', { error });
            return ResponseUtil.error(
                res,
                'Failed to update super admin status',
                500,
            );
        }
    }
}
