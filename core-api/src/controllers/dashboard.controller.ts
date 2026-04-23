import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { DashboardService } from '../services/dashboard.service';
import { ResponseUtil } from '../utils/response';
import { ServiceAuthRequest, ErrorCode } from '../types';

export class DashboardController {
    private static async getUserId(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<string | null> {
        const clerkUserId = req.clerkUserId;
        if (!clerkUserId) {
            ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                ErrorCode.UNAUTHORIZED,
            );
            return null;
        }

        const user = await prisma.user.findUnique({
            where: { clerkId: clerkUserId },
            select: { id: true },
        });

        if (!user) {
            ResponseUtil.error(res, 'User not found', 404, ErrorCode.NOT_FOUND);
            return null;
        }

        return user.id;
    }

    static async getMyTasks(req: ServiceAuthRequest, res: Response) {
        try {
            const userId = await DashboardController.getUserId(req, res);
            if (!userId) return;

            const tasks = await DashboardService.getMyTasks(userId);
            return ResponseUtil.success(res, tasks);
        }
        catch (_error) {
            return ResponseUtil.error(
                res,
                'Failed to fetch my tasks',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }

    static async getAssignedTasks(req: ServiceAuthRequest, res: Response) {
        try {
            const userId = await DashboardController.getUserId(req, res);
            if (!userId) return;

            const tasks = await DashboardService.getMyTasks(userId);
            return ResponseUtil.success(res, tasks);
        }
        catch (_error) {
            return ResponseUtil.error(
                res,
                'Failed to fetch assigned tasks',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }

    static async getRecentItems(req: ServiceAuthRequest, res: Response) {
        try {
            const userId = await DashboardController.getUserId(req, res);
            if (!userId) return;

            const limit = req.query.limit
                ? parseInt(req.query.limit as string)
                : 10;
            const items = await DashboardService.getRecentItems(userId, limit);
            return ResponseUtil.success(res, items);
        }
        catch (_error) {
            return ResponseUtil.error(
                res,
                'Failed to fetch recent items',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }

    static async getCalendarTasks(req: ServiceAuthRequest, res: Response) {
        try {
            const userId = await DashboardController.getUserId(req, res);
            if (!userId) return;

            const { startDate, endDate } = req.query;
            const tasks = await DashboardService.getCalendarTasks(
                userId,
                startDate as string,
                endDate as string,
            );
            return ResponseUtil.success(res, tasks);
        }
        catch (_error) {
            return ResponseUtil.error(
                res,
                'Failed to fetch calendar tasks',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }

    static async getStats(req: ServiceAuthRequest, res: Response) {
        try {
            const userId = await DashboardController.getUserId(req, res);
            if (!userId) return;

            const stats = await DashboardService.getDashboardStats(userId);
            return ResponseUtil.success(res, stats);
        }
        catch (_error) {
            return ResponseUtil.error(
                res,
                'Failed to fetch dashboard stats',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }
}
