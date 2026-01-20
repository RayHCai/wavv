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
            const { email, expiresAt } = req.body;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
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

            const accessLink = await AccessLinkService.createMemberAccessLink({
                email,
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
            const { email, expiresAt } = req.body;

            if (!projectId) {
                return ResponseUtil.error(
                    res,
                    'Project ID is required',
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
     * Accept a guest access link
     * POST /api/v1/access-links/:linkId/accept/guest
     * No authentication required (public endpoint)
     */
    static async acceptGuestAccessLink(req: ServiceAuthRequest, res: Response) {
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

            const result = await AccessLinkService.acceptGuestAccessLink({
                accessLinkId: linkId,
                email: email.trim().toLowerCase(),
                firstName,
                lastName,
                clerkId,
            });

            return ResponseUtil.success(res, result, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            // Return appropriate status code based on error message
            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('not active') ||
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
                `Failed to accept guest access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Accept a member access link
     * POST /api/v1/access-links/:linkId/accept/member
     * No authentication required (public endpoint)
     */
    static async acceptMemberAccessLink(
        req: ServiceAuthRequest,
        res: Response,
    ) {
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

            const result = await AccessLinkService.acceptMemberAccessLink({
                accessLinkId: linkId,
                email: email.trim().toLowerCase(),
                firstName,
                lastName,
                clerkId,
            });

            return ResponseUtil.success(res, result, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            // Return appropriate status code based on error message
            if (
                errorMessage.includes('not found') ||
                errorMessage.includes('not active') ||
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
                `Failed to accept member access link: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Complete account creation by updating temp user with real Clerk ID
     * POST /api/v1/access-links/complete-account
     * No authentication required (public endpoint)
     */
    static async completeAccountCreation(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            const { userId, clerkId, firstName, lastName } = req.body;

            if (!userId || !clerkId) {
                return ResponseUtil.error(
                    res,
                    'User ID and Clerk ID are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await AccessLinkService.completeAccountCreation({
                userId,
                clerkId,
                firstName,
                lastName,
            });

            return ResponseUtil.success(res, user);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to complete account creation: ${errorMessage}`,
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
                active: accessLink.active,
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
