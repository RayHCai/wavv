import { Response } from 'express';

import { SidebarService } from '@/services/sidebar.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { requireUser, handleControllerError } from '@/utils/controller-helpers';

export class SidebarController {
    /**
     * Get unified sidebar items
     * GET /api/v1/sidebar
     */
    static async getSidebarItems(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const items = await SidebarService.getSidebarItems(user.id);
            return ResponseUtil.success(res, items);
        }
        catch (error) {
            return handleControllerError(res, error, 'get sidebar items', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Batch reorder top-level sidebar items
     * PATCH /api/v1/sidebar/reorder
     */
    static async reorderTopLevel(req: ServiceAuthRequest, res: Response) {
        const { items } = req.body;

        if (!Array.isArray(items) || items.length === 0) {
            return ResponseUtil.error(
                res,
                'Items array is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            await SidebarService.reorderTopLevel(user.id, items);
            return ResponseUtil.success(res, { message: 'Reorder successful' });
        }
        catch (error) {
            return handleControllerError(res, error, 'reorder sidebar items', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }
}
