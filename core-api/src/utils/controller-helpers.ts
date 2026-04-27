import { Request, Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { UserService } from '@/services/user.service';
import { ProjectService } from '@/services/project.service';
import { WorkspaceService } from '@/services/workspace.service';
import { ResponseUtil } from '@/utils/response';
import { AppError, ForbiddenError } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { triggerNotification } from '@/lib/knock';

/** Shared signed-URL expiry in seconds (1 hour). */
export const DEFAULT_SIGNED_URL_EXPIRY = 3600;

/**
 * Parse and validate pagination query parameters from the request.
 * Returns { page, limit, skip } with safe defaults and clamping.
 */
export function parsePagination(
    req: Request,
    defaults: { page?: number; limit?: number } = {},
): { page: number; limit: number; skip: number } {
    const page = Math.max(
        parseInt((req.query.page as string) || String(defaults.page ?? 1), 10),
        1,
    );
    const limit = Math.min(
        Math.max(
            parseInt(
                (req.query.limit as string) || String(defaults.limit ?? 20),
                10,
            ),
            1,
        ),
        100,
    );
    const skip = (page - 1) * limit;
    return { page, limit, skip };
}

/**
 * Build a full name string from a user-like object with firstName/lastName.
 * Returns empty string if both are missing.
 */
export function getFullName(user: {
    firstName?: string | null;
    lastName?: string | null;
}): string {
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
}

/**
 * Look up the authenticated user by Clerk ID.
 * Sends a 404 response and returns null if not found.
 * Usage: const user = await requireUser(req, res); if (!user) return;
 */
export async function requireUser(req: ServiceAuthRequest, res: Response) {
    const clerkUserId = req.clerkUserId ?? req.authContext?.clerkUserId;
    if (!clerkUserId) {
        ResponseUtil.error(res, 'User not found', 404, ErrorCode.NOT_FOUND);
        return null;
    }
    const user = await UserService.findUserByClerkId(clerkUserId);
    if (!user) {
        ResponseUtil.error(res, 'User not found', 404, ErrorCode.NOT_FOUND);
        return null;
    }
    return user;
}

/**
 * Standardised catch-block handler.
 * Logs the error and sends a 500 response.
 */
export function handleControllerError(
    res: Response,
    error: unknown,
    action: string,
    context?: Record<string, unknown>,
): Response {
    if (error instanceof AppError) throw error;
    const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
    logger.error(`Failed to ${action}`, { error: errorMessage, ...context });
    return ResponseUtil.error(
        res,
        `Failed to ${action}: ${errorMessage}`,
        500,
        ErrorCode.INTERNAL_ERROR,
    );
}

/**
 * Null-guard for fetched resources. If resource is null/undefined,
 * sends a 404 response and returns false.
 * Usage: const task = await TaskService.getTaskById(id); if (!requireResource(task, res, 'Task')) return;
 */
export function requireResource<T>(
    resource: T | null | undefined,
    res: Response,
    label: string,
): resource is T {
    if (resource !== null && resource !== undefined) return true;
    ResponseUtil.error(res, `${label} not found`, 404, ErrorCode.NOT_FOUND);
    return false;
}

/**
 * Verify the user is a member OR owner of the project.
 * Sends 403 and returns false when denied; returns true when allowed.
 * Usage: if (!await requireProjectMemberOrOwner(res, projectId, userId)) return;
 */
export async function requireProjectMemberOrOwner(
    res: Response,
    projectId: string,
    userId: string,
    message = 'You do not have permission to access this project',
): Promise<boolean> {
    const isMember = await ProjectService.isUserMember(projectId, userId);
    if (isMember) return true;
    ResponseUtil.error(res, message, 403, ErrorCode.FORBIDDEN);
    return false;
}

/**
 * Verify the user is an OWNER of the project.
 * Sends 403 and returns false when denied; returns true when allowed.
 * Usage: if (!await requireProjectOwner(res, projectId, userId)) return;
 */
export async function requireProjectOwner(
    res: Response,
    projectId: string,
    userId: string,
    message = 'Only project owners can perform this action',
): Promise<boolean> {
    const isOwner = await ProjectService.isUserOwner(projectId, userId);
    if (isOwner) return true;
    ResponseUtil.error(res, message, 403, ErrorCode.FORBIDDEN);
    return false;
}

/**
 * Verify a task belongs to the given project.
 * Sends a 400 response and returns false when mismatched.
 * Usage: if (!requireTaskBelongsToProject(task, projectId, res)) return;
 */
export function requireTaskBelongsToProject(
    task: { projectId: string },
    projectId: string,
    res: Response,
): boolean {
    if (task.projectId === projectId) return true;
    ResponseUtil.error(
        res,
        'Task does not belong to this project',
        400,
        ErrorCode.VALIDATION_ERROR,
    );
    return false;
}

/**
 * Extract unique recipient Clerk IDs from project memberships, excluding the actor.
 */
export function extractProjectRecipients(
    project: any,
    excludeClerkId: string,
): string[] {
    const memberships: any[] = (project as any).memberships ?? [];
    return [
        ...new Set(
            memberships.map((m: any) => m.user?.clerkId).filter(Boolean),
        ),
    ].filter((cid) => cid !== excludeClerkId) as string[];
}

/**
 * Validate that a role string is a valid MembershipRole.
 * Sends a 400 response and returns false when invalid.
 */
export function validateMembershipRole(
    role: string | undefined,
    res: Response,
    allowedRoles: readonly string[] = ['OWNER', 'MEMBER', 'GUEST'],
): boolean {
    if (role && allowedRoles.includes(role)) return true;
    ResponseUtil.error(
        res,
        `Valid role is required (${allowedRoles.join(', ')})`,
        400,
        ErrorCode.VALIDATION_ERROR,
    );
    return false;
}

/**
 * Fire-and-forget notification to project members, excluding the actor.
 */
export function notifyMembers(
    memberships: Array<{ user: { clerkId: string } }>,
    eventType: string,
    actor: { clerkId: string; name: string },
    data: Record<string, unknown>,
): void {
    const recipients = [
        ...new Set(memberships.map((m) => m.user.clerkId)),
    ].filter((id) => id !== actor.clerkId);
    if (recipients.length > 0) {
        triggerNotification(
            eventType,
            { id: actor.clerkId, name: actor.name },
            recipients,
            data,
        );
    }
}

/**
 * Generic ownership guard. Checks that `actual === expected`.
 * Sends a 400 response with the given message and returns false when mismatched.
 * Usage: if (!requireBelongsTo(comment.parentTaskId, taskId, 'Comment does not belong to this task', res)) return;
 */
export function requireBelongsTo(
    actual: string,
    expected: string,
    message: string,
    res: Response,
): boolean {
    if (actual === expected) return true;
    ResponseUtil.error(res, message, 400, ErrorCode.VALIDATION_ERROR);
    return false;
}

/**
 * Verify a document has an organizationId and the requester has access.
 * Sends 400 if no org, throws ForbiddenError if org mismatch.
 * Returns false (with response sent) when access is denied; true when allowed.
 * Usage: if (!requireDocumentOrgAccess(document, req, res)) return;
 */
export function requireDocumentOrgAccess(
    document: { organizationId: string | null },
    req: ServiceAuthRequest,
    res: Response,
): boolean {
    if (!document.organizationId) {
        ResponseUtil.error(
            res,
            'Document is not associated with an organization',
            400,
        );
        return false;
    }
    if (
        !req.isAdminDashboard &&
        (!req.authContext ||
            req.authContext.organizationId !== document.organizationId)
    ) {
        throw new ForbiddenError(
            'You do not have permission to access this document',
        );
    }
    return true;
}

/**
 * Verify the user is an owner of the workspace.
 * Sends 403 and returns false when denied; returns true when allowed.
 * Usage: if (!await requireWorkspaceOwner(res, workspaceId, userId)) return;
 */
export async function requireWorkspaceOwner(
    res: Response,
    workspaceId: string,
    userId: string,
    message = 'Only the workspace owner can perform this action',
): Promise<boolean> {
    const isOwner = await WorkspaceService.isUserOwner(workspaceId, userId);
    if (isOwner) return true;
    ResponseUtil.error(res, message, 403, ErrorCode.FORBIDDEN);
    return false;
}

/**
 * Verify the user owns the conversation.
 * Sends 403 and returns false when denied; returns true when allowed.
 * Usage: if (!requireConversationOwner(conversation, userId, res)) return;
 */
export function requireConversationOwner(
    conversation: { createdById: string },
    userId: string,
    res: Response,
    message = 'You do not have permission to access this conversation',
): boolean {
    if (conversation.createdById === userId) return true;
    ResponseUtil.error(res, message, 403, ErrorCode.FORBIDDEN);
    return false;
}
