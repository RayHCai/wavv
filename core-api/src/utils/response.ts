import { Response } from 'express';
import { ApiResponse } from '@/types';

export class ResponseUtil {
    static success<T>(
        res: Response,
        data: T,
        statusCode: number = 200,
        meta?: any,
    ): Response {
        const response: ApiResponse<T> = {
            success: true,
            data,
            meta: {
                timestamp: new Date().toISOString(),
                path: res.req.path,
                method: res.req.method,
                ...meta,
            },
        };

        return res.status(statusCode).json(response);
    }

    static error(
        res: Response,
        message: string,
        statusCode: number = 500,
        code?: string,
        details?: any,
    ): Response {
        const response: ApiResponse = {
            success: false,
            error: {
                message,
                code,
                details,
            },
            meta: {
                timestamp: new Date().toISOString(),
                path: res.req.path,
                method: res.req.method,
            },
        };

        return res.status(statusCode).json(response);
    }
}
