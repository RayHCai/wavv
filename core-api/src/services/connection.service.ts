import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { ConnectionType } from '@prisma/client';

export interface CreateConnectionParams {
    userId: string;
    type: ConnectionType;
    name: string;
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
    metadata?: Record<string, any>;
}

export interface UpdateConnectionParams {
    name?: string;
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: Date;
    isActive?: boolean;
    metadata?: Record<string, any>;
}

export class ConnectionService {
    /**
     * Create a new connection
     */
    static async createConnection(params: CreateConnectionParams) {
        try {
            const connection = await prisma.connection.create({
                data: {
                    userId: params.userId,
                    type: params.type,
                    name: params.name,
                    accessToken: params.accessToken,
                    refreshToken: params.refreshToken,
                    expiresAt: params.expiresAt,
                    metadata: params.metadata || {},
                },
            });

            logger.info('Created connection', {
                connectionId: connection.id,
                userId: params.userId,
                type: params.type,
            });

            return connection;
        }
        catch (error) {
            logger.error('Error creating connection', {
                error,
                userId: params.userId,
                type: params.type,
            });
            throw error;
        }
    }

    /**
     * Get all connections for a user
     */
    static async getUserConnections(userId: string, includeInactive = false) {
        try {
            const where: any = { userId };
            if (!includeInactive) {
                where.isActive = true;
            }

            const connections = await prisma.connection.findMany({
                where,
                orderBy: { createdAt: 'desc' },
            });

            return connections;
        }
        catch (error) {
            logger.error('Error getting user connections', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Get connection by ID
     */
    static async getConnectionById(connectionId: string, userId: string) {
        try {
            const connection = await prisma.connection.findFirst({
                where: {
                    id: connectionId,
                    userId,
                },
            });

            return connection;
        }
        catch (error) {
            logger.error('Error getting connection by ID', {
                error,
                connectionId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Update connection
     */
    static async updateConnection(
        connectionId: string,
        userId: string,
        params: UpdateConnectionParams,
    ) {
        try {
            const connection = await prisma.connection.updateMany({
                where: {
                    id: connectionId,
                    userId,
                },
                data: {
                    ...(params.name && { name: params.name }),
                    ...(params.accessToken && {
                        accessToken: params.accessToken,
                    }),
                    ...(params.refreshToken !== undefined && {
                        refreshToken: params.refreshToken,
                    }),
                    ...(params.expiresAt && { expiresAt: params.expiresAt }),
                    ...(params.isActive !== undefined && {
                        isActive: params.isActive,
                    }),
                    ...(params.metadata && { metadata: params.metadata }),
                },
            });

            if (connection.count === 0) {
                throw new Error('Connection not found');
            }

            const updated = await prisma.connection.findUnique({
                where: { id: connectionId },
            });

            logger.info('Updated connection', {
                connectionId,
                userId,
            });

            return updated;
        }
        catch (error) {
            logger.error('Error updating connection', {
                error,
                connectionId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Delete connection (soft delete by setting isActive to false)
     */
    static async deleteConnection(connectionId: string, userId: string) {
        try {
            const connection = await prisma.connection.updateMany({
                where: {
                    id: connectionId,
                    userId,
                },
                data: {
                    isActive: false,
                },
            });

            if (connection.count === 0) {
                throw new Error('Connection not found');
            }

            logger.info('Deleted connection', {
                connectionId,
                userId,
            });

            return { success: true };
        }
        catch (error) {
            logger.error('Error deleting connection', {
                error,
                connectionId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Check if user has a connection of a specific type
     */
    static async hasConnectionType(userId: string, type: ConnectionType) {
        try {
            const connection = await prisma.connection.findFirst({
                where: {
                    userId,
                    type,
                    isActive: true,
                },
            });

            return !!connection;
        }
        catch (error) {
            logger.error('Error checking connection type', {
                error,
                userId,
                type,
            });
            throw error;
        }
    }
}
