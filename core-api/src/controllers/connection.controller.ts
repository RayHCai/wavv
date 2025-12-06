import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ResponseUtil } from '@/utils/response';
import { ConnectionService } from '@/services/connection.service';
import { UserService } from '@/services/user.service';
import { ConnectionType } from '@prisma/client';
import { asyncHandler } from '@/utils/asyncHandler';

export class ConnectionController {
    /**
     * Get all connections for current user
     * GET /api/v1/connections
     */
    static getConnections = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const user = await UserService.getUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const connections = await ConnectionService.getUserConnections(
                user.id,
            );

            return ResponseUtil.success(res, connections);
        },
    );

    /**
     * Create a new connection
     * POST /api/v1/connections
     */
    static createConnection = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const {
                type,
                name,
                accessToken,
                refreshToken,
                expiresAt,
                metadata,
            } = req.body;

            if (!type || !name || !accessToken) {
                return ResponseUtil.error(
                    res,
                    'type, name, and accessToken are required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Validate connection type
            if (!Object.values(ConnectionType).includes(type)) {
                return ResponseUtil.error(
                    res,
                    `Invalid connection type. Must be one of: ${Object.values(ConnectionType).join(', ')}`,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const user = await UserService.getUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const connection = await ConnectionService.createConnection({
                userId: user.id,
                type,
                name,
                accessToken,
                refreshToken,
                expiresAt: expiresAt ? new Date(expiresAt) : undefined,
                metadata,
            });

            return ResponseUtil.created(res, connection);
        },
    );

    /**
     * Get connection by ID
     * GET /api/v1/connections/:id
     */
    static getConnection = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            const user = await UserService.getUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const connection = await ConnectionService.getConnectionById(
                id,
                user.id,
            );

            if (!connection) {
                return ResponseUtil.error(
                    res,
                    'Connection not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, connection);
        },
    );

    /**
     * Update connection
     * PATCH /api/v1/connections/:id
     */
    static updateConnection = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;
            const {
                name,
                accessToken,
                refreshToken,
                expiresAt,
                isActive,
                metadata,
            } = req.body;

            const user = await UserService.getUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const connection = await ConnectionService.updateConnection(
                id,
                user.id,
                {
                    name,
                    accessToken,
                    refreshToken,
                    expiresAt: expiresAt ? new Date(expiresAt) : undefined,
                    isActive,
                    metadata,
                },
            );

            if (!connection) {
                return ResponseUtil.error(
                    res,
                    'Connection not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, connection);
        },
    );

    /**
     * Delete connection
     * DELETE /api/v1/connections/:id
     */
    static deleteConnection = asyncHandler(
        async (req: ServiceAuthRequest, res: Response) => {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            const user = await UserService.getUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            await ConnectionService.deleteConnection(id, user.id);

            return ResponseUtil.noContent(res);
        },
    );
}
