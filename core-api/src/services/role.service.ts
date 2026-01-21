import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateRoleParams {
    name: string;
    description?: string;
    permissionIds: string[];
    createdById?: string;
}

export interface UpdateRoleParams {
    name?: string;
    description?: string;
    permissionIds?: string[];
}

export class RoleService {
    /**
     * Get a role by ID with its permissions
     */
    static async getRoleById(roleId: string) {
        try {
            const role = await prisma.role.findUnique({
                where: { id: roleId },
                include: {
                    permissions: true,
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            return role;
        }
        catch (error) {
            logger.error('Error fetching role by ID', {
                error,
                roleId,
            });
            throw error;
        }
    }

    /**
     * Get all roles
     */
    static async getAllRoles() {
        try {
            const roles = await prisma.role.findMany({
                include: {
                    permissions: true,
                    _count: {
                        select: {
                            roleAssignments: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return roles;
        }
        catch (error) {
            logger.error('Error fetching all roles', { error });
            throw error;
        }
    }

    /**
     * Create a new role
     */
    static async createRole({
        name,
        description,
        permissionIds,
        createdById,
    }: CreateRoleParams) {
        try {
            // Verify all permissions exist
            const permissions = await prisma.permission.findMany({
                where: {
                    id: {
                        in: permissionIds,
                    },
                },
            });

            if (permissions.length !== permissionIds.length) {
                throw new Error('One or more permissions do not exist');
            }

            const role = await prisma.role.create({
                data: {
                    name,
                    description,
                    createdById,
                    permissions: {
                        connect: permissionIds.map((id) => ({ id })),
                    },
                },
                include: {
                    permissions: true,
                },
            });

            logger.info('Role created successfully', {
                roleId: role.id,
                name: role.name,
                permissionCount: permissions.length,
            });

            return role;
        }
        catch (error) {
            logger.error('Error creating role', {
                error,
                name,
            });
            throw error;
        }
    }

    /**
     * Update an existing role
     */
    static async updateRole(roleId: string, params: UpdateRoleParams) {
        try {
            const updateData: any = {};

            if (params.name !== undefined) {
                updateData.name = params.name;
            }

            if (params.description !== undefined) {
                updateData.description = params.description;
            }

            if (params.permissionIds !== undefined) {
                // Verify all permissions exist
                const permissions = await prisma.permission.findMany({
                    where: {
                        id: {
                            in: params.permissionIds,
                        },
                    },
                });

                if (permissions.length !== params.permissionIds.length) {
                    throw new Error('One or more permissions do not exist');
                }

                updateData.permissions = {
                    set: params.permissionIds.map((id) => ({ id })),
                };
            }

            const role = await prisma.role.update({
                where: { id: roleId },
                data: updateData,
                include: {
                    permissions: true,
                },
            });

            logger.info('Role updated successfully', {
                roleId: role.id,
                name: role.name,
            });

            return role;
        }
        catch (error) {
            logger.error('Error updating role', {
                error,
                roleId,
            });
            throw error;
        }
    }

    /**
     * Delete a role
     * This will cascade delete all role assignments
     */
    static async deleteRole(roleId: string) {
        try {
            await prisma.role.delete({
                where: { id: roleId },
            });

            logger.info('Role deleted successfully', {
                roleId,
            });
        }
        catch (error) {
            logger.error('Error deleting role', {
                error,
                roleId,
            });
            throw error;
        }
    }

    /**
     * Get permissions associated with a role
     */
    static async getRolePermissions(roleId: string) {
        try {
            const role = await prisma.role.findUnique({
                where: { id: roleId },
                select: {
                    permissions: true,
                },
            });

            return role?.permissions || [];
        }
        catch (error) {
            logger.error('Error fetching role permissions', {
                error,
                roleId,
            });
            throw error;
        }
    }
}
