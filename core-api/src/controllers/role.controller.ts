import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { RoleService } from '../services/role.service';
import { PermissionService } from '../services/permission.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';

// Organization-level permissions that require ORG_EDIT
const ORG_PERMISSIONS = [
    'ORG_VIEW',
    'ORG_EDIT',
    'ORG_DELETE',
    'ORG_MANAGE_MEMBERS',
];

// Project-level permissions that require PROJECT_EDIT
const PROJECT_PERMISSIONS = [
    'PROJECT_VIEW',
    'PROJECT_EDIT',
    'PROJECT_DELETE',
    'PROJECT_MANAGE_MEMBERS',
    'TASK_VIEW',
    'TASK_CREATE',
    'TASK_EDIT',
    'TASK_DELETE',
];

export class RoleController {
    /**
     * Get all roles
     * GET /api/roles
     */
    static async getAllRoles(_req: ServiceAuthRequest, res: Response) {
        try {
            const roles = await RoleService.getAllRoles();
            return ResponseUtil.success(res, roles);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch roles', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch roles: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all permissions
     * GET /api/permissions
     */
    static async getAllPermissions(_req: ServiceAuthRequest, res: Response) {
        try {
            const permissions = await PermissionService.getAllPermissions();
            return ResponseUtil.success(res, permissions);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch permissions', {
                error: errorMessage,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch permissions: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a role by ID
     * GET /api/roles/:id
     */
    static async getRole(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const role = await RoleService.getRoleById(id);

            if (!role) {
                return ResponseUtil.error(
                    res,
                    'Role not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, role);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch role', {
                error: errorMessage,
                roleId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch role: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Create a new role
     * POST /api/roles
     * Requires ORG_EDIT for org permissions or PROJECT_EDIT for project permissions
     */
    static async createRole(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId || !req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { name, description, permissionIds } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Role name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (!permissionIds || !Array.isArray(permissionIds)) {
            return ResponseUtil.error(
                res,
                'Permission IDs must be an array',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Get the permissions to check what type they are
            const permissions =
                await PermissionService.getPermissionsByIds(permissionIds);

            if (permissions.length !== permissionIds.length) {
                return ResponseUtil.error(
                    res,
                    'One or more permissions do not exist',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Check if user has required permissions based on permission types
            const permissionKeys = permissions.map(
                (p: { key: string }) => p.key,
            );
            const hasOrgPermissions = permissionKeys.some((key: string) =>
                ORG_PERMISSIONS.includes(key),
            );
            const hasProjectPermissions = permissionKeys.some((key: string) =>
                PROJECT_PERMISSIONS.includes(key),
            );

            // Check authorization
            if (hasOrgPermissions) {
                const hasOrgEdit = RoleController.hasAnyOrgPermission(
                    req.authContext,
                    'ORG_EDIT',
                );
                if (!hasOrgEdit) {
                    return ResponseUtil.error(
                        res,
                        'You need ORG_EDIT permission to create roles with organization permissions',
                        403,
                        'FORBIDDEN',
                    );
                }
            }

            if (hasProjectPermissions) {
                const hasProjectEdit = RoleController.hasAnyProjectPermission(
                    req.authContext,
                    'PROJECT_EDIT',
                );
                if (!hasProjectEdit) {
                    return ResponseUtil.error(
                        res,
                        'You need PROJECT_EDIT permission to create roles with project permissions',
                        403,
                        'FORBIDDEN',
                    );
                }
            }

            const role = await RoleService.createRole({
                name,
                description,
                permissionIds,
                createdById: user.id,
            });

            return ResponseUtil.success(res, role, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create role', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                name,
            });
            return ResponseUtil.error(
                res,
                `Failed to create role: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a role
     * PATCH /api/roles/:id
     * Requires ORG_EDIT for org permissions or PROJECT_EDIT for project permissions
     */
    static async updateRole(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId || !req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { name, description, permissionIds } = req.body;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingRole = await RoleService.getRoleById(id);
            if (!existingRole) {
                return ResponseUtil.error(
                    res,
                    'Role not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // If updating permissions, check authorization
            if (permissionIds !== undefined) {
                if (!Array.isArray(permissionIds)) {
                    return ResponseUtil.error(
                        res,
                        'Permission IDs must be an array',
                        400,
                        'VALIDATION_ERROR',
                    );
                }

                const permissions =
                    await PermissionService.getPermissionsByIds(permissionIds);

                if (permissions.length !== permissionIds.length) {
                    return ResponseUtil.error(
                        res,
                        'One or more permissions do not exist',
                        400,
                        'VALIDATION_ERROR',
                    );
                }

                const permissionKeys = permissions.map(
                    (p: { key: string }) => p.key,
                );
                const hasOrgPermissions = permissionKeys.some((key: string) =>
                    ORG_PERMISSIONS.includes(key),
                );
                const hasProjectPermissions = permissionKeys.some(
                    (key: string) => PROJECT_PERMISSIONS.includes(key),
                );

                if (hasOrgPermissions) {
                    const hasOrgEdit = RoleController.hasAnyOrgPermission(
                        req.authContext,
                        'ORG_EDIT',
                    );
                    if (!hasOrgEdit) {
                        return ResponseUtil.error(
                            res,
                            'You need ORG_EDIT permission to update roles with organization permissions',
                            403,
                            'FORBIDDEN',
                        );
                    }
                }

                if (hasProjectPermissions) {
                    const hasProjectEdit =
                        RoleController.hasAnyProjectPermission(
                            req.authContext,
                            'PROJECT_EDIT',
                        );
                    if (!hasProjectEdit) {
                        return ResponseUtil.error(
                            res,
                            'You need PROJECT_EDIT permission to update roles with project permissions',
                            403,
                            'FORBIDDEN',
                        );
                    }
                }
            }

            const role = await RoleService.updateRole(id, {
                name,
                description,
                permissionIds,
            });

            return ResponseUtil.success(res, role);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update role', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                roleId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update role: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a role
     * DELETE /api/roles/:id
     * Requires ORG_EDIT for org permissions or PROJECT_EDIT for project permissions
     */
    static async deleteRole(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId || !req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const role = await RoleService.getRoleById(id);
            if (!role) {
                return ResponseUtil.error(
                    res,
                    'Role not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check what type of permissions this role has
            const permissionKeys = role.permissions.map(
                (p: { key: string }) => p.key,
            );
            const hasOrgPermissions = permissionKeys.some((key: string) =>
                ORG_PERMISSIONS.includes(key),
            );
            const hasProjectPermissions = permissionKeys.some((key: string) =>
                PROJECT_PERMISSIONS.includes(key),
            );

            if (hasOrgPermissions) {
                const hasOrgEdit = RoleController.hasAnyOrgPermission(
                    req.authContext,
                    'ORG_EDIT',
                );
                if (!hasOrgEdit) {
                    return ResponseUtil.error(
                        res,
                        'You need ORG_EDIT permission to delete roles with organization permissions',
                        403,
                        'FORBIDDEN',
                    );
                }
            }

            if (hasProjectPermissions) {
                const hasProjectEdit = RoleController.hasAnyProjectPermission(
                    req.authContext,
                    'PROJECT_EDIT',
                );
                if (!hasProjectEdit) {
                    return ResponseUtil.error(
                        res,
                        'You need PROJECT_EDIT permission to delete roles with project permissions',
                        403,
                        'FORBIDDEN',
                    );
                }
            }

            await RoleService.deleteRole(id);

            return ResponseUtil.success(res, {
                message: 'Role deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete role', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                roleId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete role: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Helper method to check if user has a specific permission in any organization
     */
    private static hasAnyOrgPermission(
        authContext: any,
        permission: string,
    ): boolean {
        const orgPermissions = authContext.permissions.organizations;
        return Object.values(orgPermissions).some((perms: any) =>
            perms.includes(permission),
        );
    }

    /**
     * Helper method to check if user has a specific permission in any project
     */
    private static hasAnyProjectPermission(
        authContext: any,
        permission: string,
    ): boolean {
        const projectPermissions = authContext.permissions.projects;
        return Object.values(projectPermissions).some((perms: any) =>
            perms.includes(permission),
        );
    }
}
