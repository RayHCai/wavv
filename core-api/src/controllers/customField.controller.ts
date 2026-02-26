import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { CustomFieldService } from '../services/customField.service';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { ApprovalRole, DataType } from '@prisma/client';

export class CustomFieldController {
    /**
     * Create a new custom field
     * POST /api/v1/projects/:projectId/custom-fields
     */
    static async createCustomField(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const {
            name,
            description,
            defaultValue,
            dataType,
            customOptions,
            color,
            required,
            multiple,
            approvalRole,
        } = req.body;
        const { projectId } = req.params;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Custom field name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (!dataType) {
            return ResponseUtil.error(
                res,
                'Data type is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (!Object.values(DataType).includes(dataType)) {
            return ResponseUtil.error(
                res,
                'Invalid data type value',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (approvalRole !== undefined) {
            if (!Object.values(ApprovalRole).includes(approvalRole)) {
                return ResponseUtil.error(
                    res,
                    'Invalid approvalRole value',
                    400,
                    'VALIDATION_ERROR',
                );
            }
            if (
                approvalRole !== ApprovalRole.NONE &&
                dataType !== DataType.USER
            ) {
                return ResponseUtil.error(
                    res,
                    'approvalRole can only be set on USER-type fields',
                    400,
                    'VALIDATION_ERROR',
                );
            }
        }

        if (dataType === DataType.CUSTOM) {
            if (
                !customOptions ||
                !Array.isArray(customOptions) ||
                customOptions.length === 0
            ) {
                return ResponseUtil.error(
                    res,
                    'Custom options array is required for CUSTOM data type',
                    400,
                    'VALIDATION_ERROR',
                );
            }
            if (
                !customOptions.every((opt: unknown) => typeof opt === 'string')
            ) {
                return ResponseUtil.error(
                    res,
                    'All custom options must be strings',
                    400,
                    'VALIDATION_ERROR',
                );
            }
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

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const customField = await CustomFieldService.createCustomField({
                name,
                description,
                defaultValue,
                dataType,
                customOptions,
                color,
                required,
                multiple,
                approvalRole,
                projectId,
                createdById: user.id,
            });

            return ResponseUtil.success(res, customField, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create custom field', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                name,
            });
            return ResponseUtil.error(
                res,
                `Failed to create custom field: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a custom field by ID
     * GET /api/v1/projects/:projectId/custom-fields/:id
     */
    static async getCustomField(req: ServiceAuthRequest, res: Response) {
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
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const customField = await CustomFieldService.getCustomFieldById(id);
            if (!customField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (customField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            return ResponseUtil.success(res, customField);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch custom field', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                customFieldId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch custom field: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all custom fields for a project
     * GET /api/v1/projects/:projectId/custom-fields
     */
    static async getCustomFieldsByProject(
        req: ServiceAuthRequest,
        res: Response,
    ) {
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
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const customFields =
                await CustomFieldService.getCustomFieldsByProject(projectId);

            return ResponseUtil.success(res, customFields);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch custom fields by project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch custom fields: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a custom field
     * PATCH /api/v1/projects/:projectId/custom-fields/:id
     */
    static async updateCustomField(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const {
            name,
            description,
            defaultValue,
            dataType,
            customOptions,
            color,
            required,
            multiple,
            approvalRole,
        } = req.body;

        if (dataType && !Object.values(DataType).includes(dataType)) {
            return ResponseUtil.error(
                res,
                'Invalid data type value',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (customOptions !== undefined) {
            if (!Array.isArray(customOptions)) {
                return ResponseUtil.error(
                    res,
                    'Custom options must be an array',
                    400,
                    'VALIDATION_ERROR',
                );
            }
            if (
                !customOptions.every((opt: unknown) => typeof opt === 'string')
            ) {
                return ResponseUtil.error(
                    res,
                    'All custom options must be strings',
                    400,
                    'VALIDATION_ERROR',
                );
            }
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

            const existingCustomField =
                await CustomFieldService.getCustomFieldById(id);
            if (!existingCustomField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingCustomField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const customField = await CustomFieldService.updateCustomField(id, {
                name,
                description,
                defaultValue,
                dataType,
                customOptions,
                color,
                required,
                multiple,
                approvalRole,
            });

            return ResponseUtil.success(res, customField);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update custom field', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                customFieldId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update custom field: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a custom field
     * DELETE /api/v1/projects/:projectId/custom-fields/:id
     */
    static async deleteCustomField(req: ServiceAuthRequest, res: Response) {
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
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingCustomField =
                await CustomFieldService.getCustomFieldById(id);
            if (!existingCustomField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingCustomField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            await CustomFieldService.deleteCustomField(id);

            return ResponseUtil.success(res, {
                message: 'Custom field deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete custom field', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                customFieldId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete custom field: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
