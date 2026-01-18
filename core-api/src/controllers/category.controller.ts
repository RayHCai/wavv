import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { CategoryService } from '../services/category.service';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';

import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';

export class CategoryController {
    /**
     * Create a new category
     * POST /api/v1/projects/:projectId/categories
     */
    static async createCategory(req: ServiceAuthRequest, res: Response) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        // Validate request body
        const { name, description, color } = req.body;
        const { projectId } = req.params;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Category name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner of the project
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can create categories',
                    403,
                    'FORBIDDEN',
                );
            }

            // Create category
            const category = await CategoryService.createCategory({
                name,
                description,
                color,
                projectId,
            });

            return ResponseUtil.success(res, category, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create category', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                name,
            });
            return ResponseUtil.error(
                res,
                `Failed to create category: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a category
     * PATCH /api/v1/projects/:projectId/categories/:id
     */
    static async updateCategory(req: ServiceAuthRequest, res: Response) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { name, description, color } = req.body;

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if category exists
            const existingCategory = await CategoryService.getCategoryById(id);
            if (!existingCategory) {
                return ResponseUtil.error(
                    res,
                    'Category not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify category belongs to the specified project
            if (existingCategory.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Category does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Check if user is an owner of the project
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can update categories',
                    403,
                    'FORBIDDEN',
                );
            }

            // Update category
            const category = await CategoryService.updateCategory(id, {
                name,
                description,
                color,
            });

            return ResponseUtil.success(res, category);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update category', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                categoryId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update category: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a category
     * DELETE /api/v1/projects/:projectId/categories/:id
     */
    static async deleteCategory(req: ServiceAuthRequest, res: Response) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if category exists
            const existingCategory = await CategoryService.getCategoryById(id);
            if (!existingCategory) {
                return ResponseUtil.error(
                    res,
                    'Category not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify category belongs to the specified project
            if (existingCategory.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Category does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Check if user is an owner of the project
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can delete categories',
                    403,
                    'FORBIDDEN',
                );
            }

            // Delete category
            await CategoryService.deleteCategory(id);

            return ResponseUtil.success(res, {
                message: 'Category deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete category', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                categoryId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete category: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all categories for a project
     * GET /api/v1/projects/:projectId/categories
     */
    static async getCategoriesByProject(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is a member or owner of the project
            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view categories for this project',
                    403,
                    'FORBIDDEN',
                );
            }

            // Get categories
            const categories =
                await CategoryService.getCategoriesByProject(projectId);

            return ResponseUtil.success(res, categories);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch categories by project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch categories: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
    /**
     * Reorder categories
     * PATCH /api/v1/projects/:projectId/categories/reorder
     */
    static async reorderCategories(req: ServiceAuthRequest, res: Response) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const { categoryIds } = req.body;

        if (!Array.isArray(categoryIds)) {
            return ResponseUtil.error(
                res,
                'Invalid category IDs format. Expected string array.',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner of the project (only owners can reorder for now)
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can reorder categories',
                    403,
                    'FORBIDDEN',
                );
            }

            // Reorder categories
            await CategoryService.reorderCategories(projectId, categoryIds);

            return ResponseUtil.success(res, {
                message: 'Categories reordered successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reorder categories', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                categoryIds,
            });
            return ResponseUtil.error(
                res,
                `Failed to reorder categories: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
