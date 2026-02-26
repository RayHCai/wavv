import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { ApprovalRole, DataType, CustomField } from '@prisma/client';

export interface CreateCustomFieldParams {
    name: string;
    description?: string;
    defaultValue?: string;
    dataType: DataType;
    customOptions?: string[];
    color?: string;
    required?: boolean;
    multiple?: boolean;
    approvalRole?: ApprovalRole;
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
    multiple?: boolean;
    approvalRole?: ApprovalRole;
    reviewerOrder?: number | null;
}

export class CustomFieldService {
    /**
     * Create a new custom field
     */
    static async createCustomField(params: CreateCustomFieldParams) {
        try {
            const isApprovalRoleField =
                params.approvalRole &&
                params.approvalRole !== ApprovalRole.NONE;

            // Auto-assign reviewerOrder for REVIEWER-role fields
            let reviewerOrder: number | null = null;
            if (params.approvalRole === ApprovalRole.REVIEWER) {
                const existingReviewerCount = await prisma.customField.count({
                    where: {
                        projectId: params.projectId,
                        approvalRole: ApprovalRole.REVIEWER,
                    },
                });
                reviewerOrder = existingReviewerCount + 1;
            }

            const customField = await prisma.customField.create({
                data: {
                    name: params.name,
                    description: params.description,
                    defaultValue: params.defaultValue,
                    dataType: params.dataType,
                    customOptions: params.customOptions ?? [],
                    color: params.color,
                    required: params.required ?? false,
                    multiple: isApprovalRoleField
                        ? false
                        : (params.multiple ?? false),
                    approvalRole: params.approvalRole ?? ApprovalRole.NONE,
                    reviewerOrder,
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
            if (params.approvalRole !== undefined) {
                data.approvalRole = params.approvalRole;
                // Approval-role fields must always be single-value
                if (params.approvalRole !== ApprovalRole.NONE) {
                    data.multiple = false;
                }
                else if (params.multiple !== undefined) {
                    data.multiple = params.multiple;
                }
            }
            else if (params.multiple !== undefined) {
                data.multiple = params.multiple;
            }
            if (params.reviewerOrder !== undefined)
                data.reviewerOrder = params.reviewerOrder;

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

    /**
     * Validate a custom field value against its data type
     * Returns { valid: true } if valid, or { valid: false, error: string } if invalid
     */
    static async validateCustomFieldValue(
        customField: CustomField,
        value: string,
    ): Promise<{ valid: true } | { valid: false; error: string }> {
        try {
            // For multiple-value fields, validate each element in the JSON array
            if (customField.multiple) {
                let values: string[];
                try {
                    const parsed = JSON.parse(value);
                    if (!Array.isArray(parsed)) {
                        return {
                            valid: false,
                            error: `Value for field '${customField.name}' must be a JSON array when multiple is enabled`,
                        };
                    }
                    values = parsed;
                }
                catch {
                    // If not valid JSON, treat as single value (backward compat)
                    values = [value];
                }
                for (const item of values) {
                    const result = await CustomFieldService.validateSingleValue(
                        customField,
                        item,
                    );
                    if (!result.valid) return result;
                }
                return { valid: true };
            }

            return CustomFieldService.validateSingleValue(customField, value);
        }
        catch (error) {
            logger.error('Error validating custom field value', {
                error,
                customFieldId: customField.id,
                value,
            });
            throw error;
        }
    }

    private static async validateSingleValue(
        customField: CustomField,
        value: string,
    ): Promise<{ valid: true } | { valid: false; error: string }> {
        try {
            switch (customField.dataType) {
            case DataType.STRING:
                // Any string is valid
                return { valid: true };

            case DataType.NUMBER:
                // Check if the value is a valid number
                if (isNaN(Number(value))) {
                    return {
                        valid: false,
                        error: `Value '${value}' is not a valid number for field '${customField.name}'`,
                    };
                }
                return { valid: true };

            case DataType.DATE: {
                // Check if the value is a valid date
                const date = new Date(value);
                if (isNaN(date.getTime())) {
                    return {
                        valid: false,
                        error: `Value '${value}' is not a valid date for field '${customField.name}'`,
                    };
                }
                return { valid: true };
            }

            case DataType.USER: {
                // Verify that a user with this ID exists
                const user = await prisma.user.findUnique({
                    where: { id: value },
                    select: { id: true },
                });
                if (!user) {
                    return {
                        valid: false,
                        error: `User with ID '${value}' does not exist for field '${customField.name}'`,
                    };
                }
                return { valid: true };
            }

            case DataType.TASK: {
                // Verify that a task with this ID exists
                const task = await prisma.task.findUnique({
                    where: { id: value },
                    select: { id: true },
                });
                if (!task) {
                    return {
                        valid: false,
                        error: `Task with ID '${value}' does not exist for field '${customField.name}'`,
                    };
                }
                return { valid: true };
            }

            case DataType.DOCUMENT: {
                // Verify that a document with this ID exists
                const document = await prisma.document.findUnique({
                    where: { id: value },
                    select: { id: true },
                });
                if (!document) {
                    return {
                        valid: false,
                        error: `Document with ID '${value}' does not exist for field '${customField.name}'`,
                    };
                }
                return { valid: true };
            }

            case DataType.CUSTOM:
                // Verify that the value is in the customOptions
                if (!customField.customOptions.includes(value)) {
                    return {
                        valid: false,
                        error: `Value '${value}' is not a valid option for field '${customField.name}'. Valid options: ${customField.customOptions.join(', ')}`,
                    };
                }
                return { valid: true };

            default:
                return {
                    valid: false,
                    error: `Unknown data type for field '${customField.name}'`,
                };
            }
        }
        catch (error) {
            logger.error('Error validating custom field value', {
                error,
                customFieldId: customField.id,
                value,
            });
            throw error;
        }
    }
}
