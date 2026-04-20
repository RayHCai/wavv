import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { SuperAdminService } from '@/services/superAdmin.service';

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
}
