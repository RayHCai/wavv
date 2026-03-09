import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { SectionService } from '../services/section.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';

export class SectionController {
    /**
     * GET /api/v1/projects/:projectId/sections
     */
    static async getSections(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const sections = await SectionService.getSectionsByProject(projectId);
        return ResponseUtil.success(res, sections);
    }

    /**
     * POST /api/v1/projects/:projectId/sections
     */
    static async createSection(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const { name } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Section name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        const user = await UserService.findUserByClerkId(req.clerkUserId);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        const section = await SectionService.createSection({
            name,
            projectId,
            createdById: user.id,
        });

        return ResponseUtil.success(res, section, 201);
    }

    /**
     * PATCH /api/v1/projects/:projectId/sections/:sectionId
     */
    static async updateSection(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { sectionId } = req.params;
        const { name, order, color } = req.body;

        const existing = await SectionService.getSectionById(sectionId);
        if (!existing) {
            return ResponseUtil.error(
                res,
                'Section not found',
                404,
                'NOT_FOUND',
            );
        }

        const section = await SectionService.updateSection(sectionId, {
            name,
            order,
            color,
        });
        return ResponseUtil.success(res, section);
    }

    /**
     * DELETE /api/v1/projects/:projectId/sections/:sectionId
     */
    static async deleteSection(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { sectionId } = req.params;

        const existing = await SectionService.getSectionById(sectionId);
        if (!existing) {
            return ResponseUtil.error(
                res,
                'Section not found',
                404,
                'NOT_FOUND',
            );
        }

        await SectionService.deleteSection(sectionId);
        return ResponseUtil.success(res, { deleted: true });
    }
}
