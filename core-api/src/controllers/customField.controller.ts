import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '../types';
import { CustomFieldService } from '../services/customField.service';
import { ProjectService } from '../services/project.service';
import { ResponseUtil } from '../utils/response';
import { DataType } from '@prisma/client';
import {
    requireUser,
    handleControllerError,
} from '../utils/controller-helpers';

export class CustomFieldController {
    /**
     * Create a new custom field
     * POST /api/v1/projects/:projectId/custom-fields
     */
    static async createCustomField(req: ServiceAuthRequest, res: Response) {
        const {
            name,
            description,
            defaultValue,
            dataType,
            customOptions,
            color,
            required,
            multiple,
            order,
            width,
        } = req.body;
        const { projectId } = req.params;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Custom field name is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (!dataType) {
            return ResponseUtil.error(
                res,
                'Data type is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (!Object.values(DataType).includes(dataType)) {
            return ResponseUtil.error(
                res,
                'Invalid data type value',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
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
                    ErrorCode.VALIDATION_ERROR,
                );
            }
            if (
                !customOptions.every((opt: unknown) => typeof opt === 'string')
            ) {
                return ResponseUtil.error(
                    res,
                    'All custom options must be strings',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            const customField = await CustomFieldService.createCustomField(
                {
                    name,
                    description,
                    defaultValue,
                    dataType,
                    customOptions,
                    color,
                    required,
                    multiple,
                    order,
                    width,
                    projectId,
                    createdById: user.id,
                },
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, customField, 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'create custom field', {
                clerkUserId: req.clerkUserId!,
                projectId,
                name,
            });
        }
    }

    /**
     * Get a custom field by ID
     * GET /api/v1/projects/:projectId/custom-fields/:id
     */
    static async getCustomField(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const customField = await CustomFieldService.getCustomFieldById(id);
            if (!customField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            if (customField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            return ResponseUtil.success(res, customField);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch custom field', {
                clerkUserId: req.clerkUserId!,
                projectId,
                customFieldId: id,
            });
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
        const { projectId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            const customFields =
                await CustomFieldService.getCustomFieldsByProject(projectId);

            return ResponseUtil.success(res, customFields);
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'fetch custom fields by project',
                { clerkUserId: req.clerkUserId!, projectId },
            );
        }
    }

    /**
     * Update a custom field
     * PATCH /api/v1/projects/:projectId/custom-fields/:id
     */
    static async updateCustomField(req: ServiceAuthRequest, res: Response) {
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
            order,
            width,
        } = req.body;

        if (dataType && !Object.values(DataType).includes(dataType)) {
            return ResponseUtil.error(
                res,
                'Invalid data type value',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (customOptions !== undefined) {
            if (!Array.isArray(customOptions)) {
                return ResponseUtil.error(
                    res,
                    'Custom options must be an array',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }
            if (
                !customOptions.every((opt: unknown) => typeof opt === 'string')
            ) {
                return ResponseUtil.error(
                    res,
                    'All custom options must be strings',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingCustomField =
                await CustomFieldService.getCustomFieldById(id);
            if (!existingCustomField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            if (existingCustomField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const customField = await CustomFieldService.updateCustomField(
                id,
                {
                    name,
                    description,
                    defaultValue,
                    dataType,
                    customOptions,
                    color,
                    required,
                    multiple,
                    order,
                    width,
                },
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, customField);
        }
        catch (error) {
            return handleControllerError(res, error, 'update custom field', {
                clerkUserId: req.clerkUserId!,
                projectId,
                customFieldId: id,
            });
        }
    }

    /**
     * Delete a custom field
     * DELETE /api/v1/projects/:projectId/custom-fields/:id
     */
    static async deleteCustomField(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingCustomField =
                await CustomFieldService.getCustomFieldById(id);
            if (!existingCustomField) {
                return ResponseUtil.error(
                    res,
                    'Custom field not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            if (existingCustomField.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Custom field does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            await CustomFieldService.deleteCustomField(id, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            return ResponseUtil.success(res, {
                message: 'Custom field deleted successfully',
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'delete custom field', {
                clerkUserId: req.clerkUserId!,
                projectId,
                customFieldId: id,
            });
        }
    }
}
