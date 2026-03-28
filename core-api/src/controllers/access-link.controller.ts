import { Response } from 'express';

import { AccessLinkService } from '@/services/access-link.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';

export class AccessLinkController {
    /**
     * Create a member access link
     * POST /api/v1/organizations/:organizationId/access-links/member
     * Requires: ORG_MANAGE_MEMBERS
     */
    static async createMemberAccessLink(
        req: ServiceAuthRequest,
        res: Response,
    ) {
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
            const { email, firstName, lastName } = req.body;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!email || typeof email !== 'string' || !email.includes('@')) {
                return ResponseUtil.error(
                    res,
                    'Valid email is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Set expiration date to 1 week from now
            const expirationDate = new Date();
            expirationDate.setDate(expirationDate.getDate() + 7);

            // Get the user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const accessLink = await AccessLinkService.createMemberAccessLink({
                email,
                firstName: firstName || undefined,
                lastName: lastName || undefined,
                expiresAt: expirationDate,
                createdById: user.id,
                organizationId,
            });

            return ResponseUtil.success(res, accessLink, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create member access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * List access links for an organization
     * GET /api/v1/organizations/:organizationId/access-links
     * Requires: org admin
     */
    static async listOrganizationAccessLinks(
        req: ServiceAuthRequest,
        res: Response,
    ) {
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
            const { type, status } = req.query;

            const accessLinks =
                await AccessLinkService.listOrganizationAccessLinks(
                    organizationId,
                    {
                        type: type as 'MEMBER' | 'GUEST' | undefined,
                        status: status as
                            | 'pending'
                            | 'accepted'
                            | 'expired'
                            | 'archived'
                            | undefined,
                    },
                );

            return ResponseUtil.success(res, accessLinks);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to list access links: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * List access links for a project
     * GET /api/v1/projects/:projectId/access-links
     * Requires: full project access
     */
    static async listProjectAccessLinks(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { projectId } = req.params;
            const { status } = req.query;

            const accessLinks = await AccessLinkService.listProjectAccessLinks(
                projectId,
                {
                    status: status as
                        | 'pending'
                        | 'accepted'
                        | 'expired'
                        | 'archived'
                        | undefined,
                },
            );

            return ResponseUtil.success(res, accessLinks);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to list project access links: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Resend a member access link invitation
     * POST /api/v1/organizations/:organizationId/access-links/:linkId/resend
     * Requires: org admin
     */
    static async resendMemberAccessLink(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { linkId } = req.params;

            if (!linkId) {
                return ResponseUtil.error(
                    res,
                    'Access link ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const accessLink = await AccessLinkService.resendAccessLink(linkId);

            return ResponseUtil.success(res, accessLink);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('archived') ||
                errorMessage.includes('expired') ||
                errorMessage.includes('already been used')
            ) {
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            return ResponseUtil.error(
                res,
                `Failed to resend access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Create a guest access link
     * POST /api/v1/projects/:projectId/access-links/guest
     * Requires: PROJECT_MANAGE_MEMBERS
     */
    static async createGuestAccessLink(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { projectId } = req.params;
            const { email, expiresAt, organizationId, workspaceId } = req.body;

            if (!projectId) {
                return ResponseUtil.error(
                    res,
                    'Project ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!email || typeof email !== 'string' || !email.includes('@')) {
                return ResponseUtil.error(
                    res,
                    'Valid email is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!workspaceId) {
                return ResponseUtil.error(
                    res,
                    'Workspace ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!expiresAt) {
                return ResponseUtil.error(
                    res,
                    'Expiration date is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const expirationDate = new Date(expiresAt);
            if (isNaN(expirationDate.getTime())) {
                return ResponseUtil.error(
                    res,
                    'Invalid expiration date',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (expirationDate <= new Date()) {
                return ResponseUtil.error(
                    res,
                    'Expiration date must be in the future',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Get the user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            const accessLink = await AccessLinkService.createGuestAccessLink({
                email,
                expiresAt: expirationDate,
                createdById: user.id,
                projectId,
                organizationId,
                workspaceId,
            });

            return ResponseUtil.success(res, accessLink, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create guest access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Archive a member access link
     * DELETE /api/v1/organizations/:organizationId/access-links/:linkId
     * Requires: ORG_MANAGE_MEMBERS
     */
    static async archiveMemberAccessLink(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { linkId } = req.params;

            if (!linkId) {
                return ResponseUtil.error(
                    res,
                    'Access link ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Verify the link is a member link
            const existingLink =
                await AccessLinkService.getAccessLinkById(linkId);

            if (!existingLink) {
                return ResponseUtil.error(
                    res,
                    'Access link not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingLink.type !== 'MEMBER') {
                return ResponseUtil.error(
                    res,
                    'Invalid access link type',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const accessLink =
                await AccessLinkService.archiveAccessLink(linkId);

            return ResponseUtil.success(res, accessLink);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to archive member access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Archive a guest access link
     * DELETE /api/v1/projects/:projectId/access-links/:linkId
     * Requires: PROJECT_MANAGE_MEMBERS
     */
    static async archiveGuestAccessLink(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { linkId } = req.params;

            if (!linkId) {
                return ResponseUtil.error(
                    res,
                    'Access link ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Verify the link is a guest link
            const existingLink =
                await AccessLinkService.getAccessLinkById(linkId);

            if (!existingLink) {
                return ResponseUtil.error(
                    res,
                    'Access link not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingLink.type !== 'GUEST') {
                return ResponseUtil.error(
                    res,
                    'Invalid access link type',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const accessLink =
                await AccessLinkService.archiveAccessLink(linkId);

            return ResponseUtil.success(res, accessLink);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to archive guest access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Accept an access link (handles both guest and member types)
     * POST /api/v1/access-links/:linkId/accept
     * No authentication required (public endpoint)
     */
    static async acceptAccessLink(req: ServiceAuthRequest, res: Response) {
        try {
            const { linkId } = req.params;
            const { email, firstName, lastName, clerkId } = req.body;

            if (!linkId) {
                return ResponseUtil.error(
                    res,
                    'Access link ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!email || typeof email !== 'string' || !email.includes('@')) {
                return ResponseUtil.error(
                    res,
                    'Valid email is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Get the access link to determine its type
            const accessLink =
                await AccessLinkService.getAccessLinkById(linkId);

            if (!accessLink) {
                return ResponseUtil.error(
                    res,
                    'Access link not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const acceptParams = {
                accessLinkId: linkId,
                email: email.trim().toLowerCase(),
                firstName,
                lastName,
                clerkId,
            };

            // Call the appropriate service method based on link type
            const result =
                accessLink.type === 'GUEST'
                    ? await AccessLinkService.acceptGuestAccessLink(
                        acceptParams,
                    )
                    : await AccessLinkService.acceptMemberAccessLink(
                        acceptParams,
                    );

            return ResponseUtil.success(res, result, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            // Return appropriate status code based on error message
            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('deleted') ||
                errorMessage.includes('expired')
            ) {
                return ResponseUtil.error(res, errorMessage, 404, 'NOT_FOUND');
            }

            if (
                errorMessage.includes('does not match') ||
                errorMessage.includes('Invalid')
            ) {
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            return ResponseUtil.error(
                res,
                `Failed to accept access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get access link by ID
     * GET /api/v1/access-links/:linkId
     * No authentication required (public endpoint)
     */
    static async getAccessLink(req: ServiceAuthRequest, res: Response) {
        try {
            const { linkId } = req.params;

            if (!linkId) {
                return ResponseUtil.error(
                    res,
                    'Access link ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const accessLink =
                await AccessLinkService.getAccessLinkById(linkId);

            if (!accessLink) {
                return ResponseUtil.error(
                    res,
                    'Access link not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Only return basic information (don't expose sensitive data)
            return ResponseUtil.success(res, {
                id: accessLink.id,
                type: accessLink.type,
                active: accessLink.deletedAt === null,
                expiresAt: accessLink.expiresAt,
                email: accessLink.email,
                project: accessLink.project,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
