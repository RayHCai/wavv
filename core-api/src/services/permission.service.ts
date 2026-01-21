import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export class PermissionService {
    /**
     * Get all permissions
     */
    static async getAllPermissions() {
        try {
            const permissions = await prisma.permission.findMany({
                orderBy: {
                    key: 'asc',
                },
            });

            return permissions;
        }
        catch (error) {
            logger.error('Error fetching all permissions', { error });
            throw error;
        }
    }

    /**
     * Get a permission by key
     */
    static async getPermissionByKey(key: string) {
        try {
            const permission = await prisma.permission.findUnique({
                where: { key },
            });

            return permission;
        }
        catch (error) {
            logger.error('Error fetching permission by key', {
                error,
                key,
            });
            throw error;
        }
    }

    /**
     * Get permissions by their IDs
     */
    static async getPermissionsByIds(ids: string[]) {
        try {
            const permissions = await prisma.permission.findMany({
                where: {
                    id: {
                        in: ids,
                    },
                },
            });

            return permissions;
        }
        catch (error) {
            logger.error('Error fetching permissions by IDs', { error });
            throw error;
        }
    }
}
