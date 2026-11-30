import { Response } from 'express';
import { DashboardService } from '@/services/dashboard.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { requireUser, handleControllerError } from '@/utils/controller-helpers';

export class DashboardController {
    static async getMyTasks(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const page = Math.max(1, parseInt(req.query.page as string) || 1);
            const limit = Math.min(
                50,
                Math.max(1, parseInt(req.query.limit as string) || 5),
            );

            const result = await DashboardService.getMyTasks(
                user.id,
                page,
                limit,
            );
            return ResponseUtil.success(res, result.tasks, 200, {
                total: result.total,
                page: result.page,
                limit: result.limit,
                totalPages: result.totalPages,
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch my tasks');
        }
    }

    static async getRecentItems(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const limit = parseInt(req.query.limit as string) || 10;
            const items = await DashboardService.getRecentItems(user.id, limit);
            return ResponseUtil.success(res, items);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch recent items');
        }
    }

    static async getCalendarTasks(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const { startDate, endDate } = req.query;
            const tasks = await DashboardService.getCalendarTasks(
                user.id,
                startDate as string,
                endDate as string,
            );
            return ResponseUtil.success(res, tasks);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch calendar tasks');
        }
    }

    static async getStats(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const stats = await DashboardService.getDashboardStats(user.id);
            return ResponseUtil.success(res, stats);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch dashboard stats');
        }
    }
}
