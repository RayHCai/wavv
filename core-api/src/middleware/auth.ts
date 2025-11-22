import { Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

interface JWTPayload {
    id: string;
    email: string;
    role: string;
    iat?: number;
    exp?: number;
}

/**
 * Authentication middleware that handles two authentication scenarios:
 * 1. User JWT authentication (for frontend requests)
 * 2. Service secret bearer token (for internal service-to-service requests)
 */
export function authMiddleware(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
): void {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader) {
            throw new UnauthorizedError('No authorization header provided');
        }

        if (!authHeader.startsWith('Bearer ')) {
            throw new UnauthorizedError(
                'Invalid authorization header format. Expected: Bearer <token>',
            );
        }

        const token = authHeader.substring(7); // Remove 'Bearer ' prefix

        if (!token) {
            throw new UnauthorizedError('No token provided');
        }

        // Check if this is a service-to-service authentication
        if (token === config.auth.serviceSecret) {
            logger.debug('Service-to-service authentication successful');
            req.isServiceAuth = true;
            next();

            return;
        }

        // Otherwise, attempt JWT validation for user authentication
        try {
            const decoded = jwt.verify(
                token,
                config.auth.jwtSecret,
            ) as JWTPayload;

            // Attach user information to request
            req.user = {
                id: decoded.id,
                email: decoded.email,
                role: decoded.role,
            };

            logger.debug('User JWT authentication successful', {
                userId: decoded.id,
                email: decoded.email,
            });

            next();
        }
        catch (jwtError) {
            if (jwtError instanceof jwt.TokenExpiredError) {
                throw new UnauthorizedError('Token has expired');
            }
            else if (jwtError instanceof jwt.JsonWebTokenError) {
                throw new UnauthorizedError('Invalid token');
            }
            else {
                throw new UnauthorizedError('Token verification failed');
            }
        }
    }
    catch (error) {
        // If it's already an UnauthorizedError, pass it through
        if (error instanceof UnauthorizedError) {
            next(error);
        }
        else {
            // Wrap any other errors as UnauthorizedError
            next(new UnauthorizedError('Authentication failed'));
        }
    }
}

/**
 * Middleware to require user authentication only (rejects service tokens)
 * Use this when an endpoint should only be accessible by authenticated users
 */
export function requireUserAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): void {
    authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        if (req.isServiceAuth) {
            next(
                new UnauthorizedError(
                    'This endpoint requires user authentication',
                ),
            );
            return;
        }

        if (!req.user) {
            next(new UnauthorizedError('User authentication required'));
            return;
        }

        next();
    });
}

/**
 * Middleware to require service authentication only (rejects user tokens)
 * Use this when an endpoint should only be accessible by internal services
 */
export function requireServiceAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): void {
    authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        if (!req.isServiceAuth) {
            next(
                new UnauthorizedError(
                    'This endpoint requires service authentication',
                ),
            );
            return;
        }

        next();
    });
}

// TODO: Development auth middleware

/**
 * Optional authentication middleware
 * Attempts authentication but doesn't fail if no token is provided
 * Useful for endpoints that have different behavior for authenticated vs anonymous users
 */
export function optionalAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): void {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
        // No auth header, continue without authentication
        next();
        return;
    }

    // If auth header is present, validate it
    authMiddleware(req, res, next);
}
