import { Response } from 'express';

import { SharePointService } from '@/services/sharepoint.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

export class SharePointController {
    /**
     * Get all SharePoint sites the user has access to
     * GET /api/v1/sharepoint/sites
     */
    static async getSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Fetch SharePoint sites
            const sitesResponse = await SharePointService.getUserSites(user.id);

            return ResponseUtil.success(res, sitesResponse);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Save user's selected SharePoint sites
     * POST /api/v1/sharepoint/sites/selected
     */
    static async saveSelectedSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User is not part of an organization',
                    400,
                    'NO_ORGANIZATION',
                );
            }

            // Validate request body
            const { sites } = req.body;

            if (!Array.isArray(sites)) {
                return ResponseUtil.error(
                    res,
                    'Invalid request: sites must be an array',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Validate each site has required fields
            for (const site of sites) {
                if (!site.id || !site.name || !site.webUrl) {
                    return ResponseUtil.error(
                        res,
                        'Each site must have id, name, and webUrl',
                        400,
                        'INVALID_REQUEST',
                    );
                }
            }

            // Save organization's selected sites
            const savedSites = await SharePointService.saveSelectedSites(
                user.organizationId,
                sites,
            );

            // TODO: Need to trigger deletion for removed sites

            // Trigger ingestion for the newly selected sites (fire-and-forget)
            // A failure here (e.g. SQS credentials not configured) should not
            // prevent the user from completing onboarding.
            SharePointService.ingestOrganizationSharePoint(
                user.organizationId,
                {
                    clerkId: req.clerkUserId,
                    userId: user.id,
                },
            ).catch((err) => {
                logger.error('Failed to trigger SharePoint ingestion', {
                    organizationId: user.organizationId,
                    error: err instanceof Error ? err.message : err,
                });
            });

            return ResponseUtil.success(res, { selectedSites: savedSites });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to save selected SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get selected SharePoint sites for the current user's organization
     * GET /api/v1/sharepoint/sites/selected
     */
    static async getSelectedSites(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Find user by Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User is not part of an organization',
                    400,
                    'NO_ORGANIZATION',
                );
            }

            // Get selected sites for the organization
            const selectedSites = await SharePointService.getSelectedSites(
                user.organizationId,
            );

            return ResponseUtil.success(res, { selectedSites });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch selected SharePoint sites: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get a single SharePoint site by ID
     * GET /api/v1/sharepoint/sites/:siteId
     * Service-to-service auth required
     */
    static async getSiteById(req: ServiceAuthRequest, res: Response) {
        try {
            const { siteId } = req.params;

            if (!siteId) {
                return ResponseUtil.error(
                    res,
                    'Site ID is required',
                    400,
                    'BAD_REQUEST',
                );
            }

            // Fetch the site by ID
            const site = await SharePointService.getSiteById(siteId);

            return ResponseUtil.success(res, site);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            // Check if site was not found
            if (errorMessage.includes('not found')) {
                return ResponseUtil.error(
                    res,
                    `SharePoint site not found`,
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.error(
                res,
                `Failed to fetch SharePoint site: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
