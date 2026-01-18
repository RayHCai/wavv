import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export interface CreateCategoryParams {
    name: string;
    description?: string;
    color?: string;
    projectId: string;
}

export interface UpdateCategoryParams {
    name?: string;
    description?: string;
    color?: string;
}

export class CategoryService {
    /**
     * Create a new category
     */
    static async createCategory(params: CreateCategoryParams) {
        try {
            const category = await prisma.category.create({
                data: {
                    name: params.name,
                    description: params.description,
                    color: params.color,
                    project: {
                        connect: { id: params.projectId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                },
            });

            logger.info('Created new category', {
                categoryId: category.id,
                projectId: params.projectId,
                name: params.name,
            });

            return category;
        }
        catch (error) {
            logger.error('Error creating category', {
                error,
                projectId: params.projectId,
                name: params.name,
            });
            throw error;
        }
    }

    /**
     * Get a category by ID
     */
    static async getCategoryById(categoryId: string) {
        try {
            const category = await prisma.category.findUnique({
                where: { id: categoryId },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                },
            });

            return category;
        }
        catch (error) {
            logger.error('Error fetching category', { error, categoryId });
            throw error;
        }
    }

    /**
     * Get all categories for a project
     */
    static async getCategoriesByProject(projectId: string) {
        try {
            const categories = await prisma.category.findMany({
                where: { projectId },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                },
                orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
            });

            return categories;
        }
        catch (error) {
            logger.error('Error fetching categories by project', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Update a category
     */
    static async updateCategory(
        categoryId: string,
        params: UpdateCategoryParams,
    ) {
        try {
            const category = await prisma.category.update({
                where: { id: categoryId },
                data: {
                    name: params.name,
                    description: params.description,
                    color: params.color,
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                },
            });

            logger.info('Updated category', { categoryId, params });

            return category;
        }
        catch (error) {
            logger.error('Error updating category', {
                error,
                categoryId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a category
     */
    static async deleteCategory(categoryId: string) {
        try {
            await prisma.category.delete({
                where: { id: categoryId },
            });

            logger.info('Deleted category', { categoryId });
        }
        catch (error) {
            logger.error('Error deleting category', { error, categoryId });
            throw error;
        }
    }
    /**
     * Reorder categories
     */
    static async reorderCategories(projectId: string, categoryIds: string[]) {
        try {
            await prisma.$transaction(
                categoryIds.map((id, index) =>
                    prisma.category.update({
                        where: { id },
                        data: { order: index },
                    }),
                ),
            );

            logger.info('Reordered categories', {
                projectId,
                count: categoryIds.length,
            });
        }
        catch (error) {
            logger.error('Error reordering categories', {
                error,
                projectId,
                categoryIds,
            });
            throw error;
        }
    }
}
