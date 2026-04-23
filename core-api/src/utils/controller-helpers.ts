import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { UserService } from '@/services/user.service';
import { ProjectService } from '@/services/project.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { triggerNotification } from '@/lib/knock';

/**
 * Look up the authenticated user by Clerk ID.
 * Sends a 404 response and returns null if not found.
 * Usage: const user = await requireUser(req, res); if (!user) return;
 */
export async function requireUser(req: ServiceAuthRequest, res: Response) {
    const user = await UserService.findUserByClerkId(req.clerkUserId!);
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
