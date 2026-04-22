import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { UserService } from '@/services/user.service';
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
        ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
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
        'INTERNAL_SERVER_ERROR',
    );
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
