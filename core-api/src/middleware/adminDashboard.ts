import crypto from 'crypto';
import { Response, NextFunction } from 'express';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { logger } from '@/utils/logger';

const SIGNING_SECRET = config.auth.coreApiServiceSecret;
const TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

function createHmac(data: string): string {
    return crypto
        .createHmac('sha256', SIGNING_SECRET)
        .update(data)
        .digest('hex');
}

function signToken(): string {
    const payload = JSON.stringify({
        type: 'admin-dashboard',
        exp: Date.now() + TOKEN_EXPIRY_MS,
    });
    const encoded = Buffer.from(payload).toString('base64url');
    const signature = createHmac(encoded);
    return `${encoded}.${signature}`;
}

function verifyToken(token: string): boolean {
    const parts = token.split('.');
    if (parts.length !== 2) return false;

    const [encoded, signature] = parts;

    // Verify signature
    const expectedSignature = createHmac(encoded);
    if (
        !crypto.timingSafeEqual(
            Buffer.from(signature),
            Buffer.from(expectedSignature),
        )
    ) {
        return false;
    }

    // Verify expiry
    try {
        const payload = JSON.parse(
            Buffer.from(encoded, 'base64url').toString(),
        );
        if (payload.type !== 'admin-dashboard') return false;
        if (typeof payload.exp !== 'number' || payload.exp < Date.now())
            return false;
        return true;
    }
    catch {
        return false;
    }
}

/**
 * Route handler for POST /api/v1/admin-dashboard/login.
 * Validates password and returns an HMAC-signed token.
 */
export async function adminDashboardLogin(
    req: ServiceAuthRequest,
    res: Response,
) {
    const { password } = req.body;

    if (!config.adminDashboard.password) {
        return ResponseUtil.error(res, 'Admin dashboard not configured', 503);
    }

    if (!password || password !== config.adminDashboard.password) {
        return ResponseUtil.error(
            res,
            'Invalid password',
            401,
            ErrorCode.UNAUTHORIZED,
        );
    }

    const token = signToken();

    logger.info('Admin dashboard login successful');

    return ResponseUtil.success(res, { token });
}

/**
 * Middleware that validates the admin dashboard token.
 * Sets req.isAdminDashboard = true on success.
 */
export function requireAdminDashboard() {
    return (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): void => {
        try {
            const authHeader = req.headers.authorization;
            if (!authHeader?.startsWith('Bearer ')) {
                throw new UnauthorizedError(
                    'Admin dashboard authentication required',
                );
            }

            const token = authHeader.substring(7);
            if (!verifyToken(token)) {
                throw new UnauthorizedError(
                    'Invalid or expired admin dashboard token',
                );
            }

            req.isAdminDashboard = true;
            next();
        }
        catch (error) {
            if (error instanceof UnauthorizedError) {
                next(error);
            }
            else {
                logger.warn('Admin dashboard auth failed', {
                    error: error instanceof Error ? error.message : error,
                });
                next(
                    new UnauthorizedError(
                        'Admin dashboard authentication required',
                    ),
                );
            }
        }
    };
}
