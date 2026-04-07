import { Response } from 'express';

import { OrganizationService } from '@/services/organization.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';

export class OrganizationController {
    /**
     * Create a new organization
     * POST /api/v1/organizations
     */
    static async createOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { name } = req.body;

            if (!name || typeof name !== 'string' || name.trim() === '') {
                return ResponseUtil.error(
                    res,
                    'Organization name is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Get the user's database ID from their Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const organization = await OrganizationService.createOrganization({
                name: name.trim(),
                userId: user.id,
            });

            return ResponseUtil.success(res, organization, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get an organization by ID
     * GET /api/v1/organizations/:id
     */
    static async getOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const organization =
                await OrganizationService.getOrganizationById(id);

            if (!organization) {
                return ResponseUtil.error(
                    res,
                    'Organization not found',
                    404,
                    'ORGANIZATION_NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update organization details (industry, size, description)
     * PATCH /api/v1/organizations/:id/details
     */
    static async updateDetails(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;
            const { industry, size, description } = req.body;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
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

            const organization =
                await OrganizationService.updateOrganizationDetails(
                    id,
                    {
                        industry,
                        size,
                        description,
                    },
                    { userId: user.id, organizationId: id },
                );

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update organization details: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Rename an organization
     * PATCH /api/v1/organizations/:id
     */
    static async renameOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;
            const { name } = req.body;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!name || typeof name !== 'string' || name.trim() === '') {
                return ResponseUtil.error(
                    res,
                    'Organization name is required',
                    400,
                    'VALIDATION_ERROR',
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

            const organization = await OrganizationService.renameOrganization(
                id,
                { name: name.trim() },
                { userId: user.id, organizationId: id },
            );

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to rename organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Delete an organization (marks all users as inactive)
     * DELETE /api/v1/organizations/:id
     */
    static async deleteOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const result = await OrganizationService.deleteOrganization(id);

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to delete organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get all members of an organization
     * GET /api/v1/organizations/:id/members
     */
    static async getMembers(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const members =
                await OrganizationService.getOrganizationMembers(id);

            return ResponseUtil.success(res, members);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get organization members: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Remove a user from an organization (marks user as inactive)
     * DELETE /api/v1/organizations/:id/users/:userId
     */
    static async removeUser(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id, userId } = req.params;

            if (!id || !userId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID and User ID are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const actor = await UserService.findUserByClerkId(req.clerkUserId);
            if (!actor) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const user = await OrganizationService.removeUserFromOrganization(
                id,
                userId,
                { userId: actor.id, organizationId: id },
            );

            return ResponseUtil.success(res, user);
        }
        catch (error) {
            if (
                error instanceof Error &&
                error.message.includes('not found or does not belong')
            ) {
                return ResponseUtil.error(
                    res,
                    error.message,
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to remove user from organization: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update shell limits for an organization
     * PATCH /api/v1/organizations/:id/limits
     */
    static async updateLimits(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;
            const { userLimit, documentLimit, chatLimit } = req.body;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const organization = await OrganizationService.updateLimits(id, {
                userLimit:
                    userLimit === '' || userLimit === undefined
                        ? null
                        : Number(userLimit),
                documentLimit:
                    documentLimit === '' || documentLimit === undefined
                        ? null
                        : Number(documentLimit),
                chatLimit:
                    chatLimit === '' || chatLimit === undefined
                        ? null
                        : Number(chatLimit),
            });

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update limits: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    // ─── Branding ────────────────────────────────────────────────

    /**
     * Get organization branding
     * GET /api/v1/organizations/:organizationId/branding
     */
    static async getBranding(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { organizationId } = req.params;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const branding =
                await OrganizationService.getBranding(organizationId);

            return ResponseUtil.success(res, branding);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get branding: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update organization branding (colors)
     * PATCH /api/v1/organizations/:organizationId/branding
     */
    static async updateBranding(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { organizationId } = req.params;
            const { brandColor, accentColor } = req.body;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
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

            const branding = await OrganizationService.updateBranding(
                organizationId,
                { brandColor, accentColor },
                { userId: user.id, organizationId },
            );

            return ResponseUtil.success(res, branding);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update branding: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get a signed upload URL for the organization logo
     * POST /api/v1/organizations/:organizationId/branding/logo-upload-url
     */
    static async getLogoUploadUrl(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { organizationId } = req.params;
            const { contentType } = req.body;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (
                !contentType ||
                typeof contentType !== 'string' ||
                !contentType.startsWith('image/')
            ) {
                return ResponseUtil.error(
                    res,
                    'A valid image content type is required (e.g. image/png)',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const result = await OrganizationService.getLogoUploadUrl(
                organizationId,
                contentType,
            );

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get logo upload URL: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Delete the organization logo
     * DELETE /api/v1/organizations/:organizationId/branding/logo
     */
    static async deleteLogo(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { organizationId } = req.params;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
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

            const result = await OrganizationService.deleteLogo(
                organizationId,
                { userId: user.id, organizationId },
            );

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to delete logo: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    static async updateMemberRole(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id, userId } = req.params;
            const { role } = req.body;

            if (!id || !userId || !role) {
                return ResponseUtil.error(
                    res,
                    'Organization ID, User ID, and role are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (role !== 'ADMIN' && role !== 'MEMBER' && role !== 'GUEST') {
                return ResponseUtil.error(
                    res,
                    'Role must be ADMIN, MEMBER, or GUEST',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const actor = await UserService.findUserByClerkId(req.clerkUserId);
            if (!actor) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const result = await OrganizationService.updateMemberRole(
                id,
                userId,
                role,
                { userId: actor.id, organizationId: id },
            );

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update member role: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
