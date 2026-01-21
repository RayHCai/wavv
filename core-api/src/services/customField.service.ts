import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { DataType } from '@prisma/client';

export interface CreateCustomFieldParams {
    name: string;
    description?: string;
    defaultValue?: string;
    dataType: DataType;
    customOptions?: string[];
    color?: string;
    required?: boolean;
    projectId: string;
    createdById: string;
}

export interface UpdateCustomFieldParams {
    name?: string;
    description?: string;
    defaultValue?: string;
    dataType?: DataType;
    customOptions?: string[];
    color?: string;
    required?: boolean;
}

export class CustomFieldService {
    /**
     * Create a new custom field
     */
    static async createCustomField(params: CreateCustomFieldParams) {
        try {
            const customField = await prisma.customField.create({
                data: {
                    name: params.name,
                    description: params.description,
                    defaultValue: params.defaultValue,
                    dataType: params.dataType,
                    customOptions: params.customOptions ?? [],
                    color: params.color,
                    required: params.required ?? false,
                    project: {
                        connect: { id: params.projectId },
                    },
                    createdBy: {
                        connect: { id: params.createdById },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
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

            logger.info('Created new custom field', {
                customFieldId: customField.id,
                projectId: params.projectId,
                name: params.name,
            });

            return customField;
        }
        catch (error) {
            logger.error('Error creating custom field', {
                error,
                projectId: params.projectId,
                name: params.name,
            });
            throw error;
        }
    }

    /**
     * Get a custom field by ID
     */
    static async getCustomFieldById(customFieldId: string) {
        try {
            const customField = await prisma.customField.findUnique({
                where: { id: customFieldId },
                include: {
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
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

            return customField;
        }
        catch (error) {
            logger.error('Error fetching custom field', {
                error,
                customFieldId,
            });
            throw error;
        }
    }

    /**
     * Get all custom fields for a project
     */
    static async getCustomFieldsByProject(projectId: string) {
        try {
            const customFields = await prisma.customField.findMany({
                where: { projectId },
                include: {
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return customFields;
        }
        catch (error) {
            logger.error('Error fetching custom fields by project', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Update a custom field
     */
    static async updateCustomField(
        customFieldId: string,
        params: UpdateCustomFieldParams,
    ) {
        try {
            const data: any = {};

            if (params.name !== undefined) data.name = params.name;
            if (params.description !== undefined)
                data.description = params.description;
            if (params.defaultValue !== undefined)
                data.defaultValue = params.defaultValue;
            if (params.dataType !== undefined) data.dataType = params.dataType;
            if (params.customOptions !== undefined)
                data.customOptions = params.customOptions;
            if (params.color !== undefined) data.color = params.color;
            if (params.required !== undefined) data.required = params.required;

            const customField = await prisma.customField.update({
                where: { id: customFieldId },
                data,
                include: {
                    project: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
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

            logger.info('Updated custom field', { customFieldId, params });

            return customField;
        }
        catch (error) {
            logger.error('Error updating custom field', {
                error,
                customFieldId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a custom field
     */
    static async deleteCustomField(customFieldId: string) {
        try {
            await prisma.customField.delete({
                where: { id: customFieldId },
            });

            logger.info('Deleted custom field', { customFieldId });
        }
        catch (error) {
            logger.error('Error deleting custom field', {
                error,
                customFieldId,
            });
            throw error;
        }
    }
}
