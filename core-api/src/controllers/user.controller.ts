import { Request, Response } from 'express';
import { ResponseUtil } from '@/utils/response';
import { UserService } from '@/services/user.service';

export class UserController {
    private userService: UserService;

    constructor() {
        this.userService = new UserService();
    }

    async getAll(req: Request, res: Response): Promise<void> {
        const page = parseInt(req.query.page as string) || 1;
        const limit = parseInt(req.query.limit as string) || 10;

        const { users, total } = await this.userService.getAll(page, limit);

        ResponseUtil.paginated(res, users, page, limit, total);
    }

    async getById(req: Request, res: Response): Promise<void> {
        const { id } = req.params;
        const user = await this.userService.getById(id);

        ResponseUtil.success(res, user);
    }

    async create(req: Request, res: Response): Promise<void> {
        const user = await this.userService.create(req.body);

        ResponseUtil.created(res, user);
    }

    async update(req: Request, res: Response): Promise<void> {
        const { id } = req.params;
        const user = await this.userService.update(id, req.body);

        ResponseUtil.success(res, user);
    }

    async delete(req: Request, res: Response): Promise<void> {
        const { id } = req.params;
        await this.userService.delete(id);

        ResponseUtil.noContent(res);
    }
}
