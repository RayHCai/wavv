import { Response, NextFunction } from 'express';
import { verifyToken } from '@clerk/backend';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

/**
 * Authentication middleware that handles two authentication scenarios:
 * 1. User JWT authentication via Clerk (for frontend requests)
 * 2. Service secret bearer token (for internal service-to-service requests)
 */
export async function authMiddleware(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
): Promise<void> {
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

        // Otherwise, attempt Clerk JWT validation for user authentication
        try {
            const sessionToken = await verifyToken(token, {
                secretKey: config.auth.clerkSecretKey,
            });

            // Extract user information from Clerk token
            // Clerk JWT payload structure: { sub: userId, email: email, ... }
            const clerkUserId =
                sessionToken.sub || (sessionToken as any).userId;
            const email =
                (sessionToken as any).email ||
                (sessionToken as any).primaryEmailAddress;

            if (!clerkUserId) {
                throw new UnauthorizedError('Invalid token: missing user ID');
            }

            // Attach user information to request
            req.user = {
                id: clerkUserId, // Using Clerk user ID as the identifier
                email: email || '',
                role: 'user', // Default role, can be enhanced later
            };

            // Store Clerk user ID for database lookups
            req.clerkUserId = clerkUserId;

            logger.debug('User Clerk JWT authentication successful', {
                clerkUserId,
                email,
            });

            next();
        }
        catch (clerkError: any) {
            logger.error('Clerk token verification failed', {
                error: clerkError.message || clerkError,
            });
            throw new UnauthorizedError('Invalid or expired token');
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
 * Middleware to require authentication (accepts both user and service tokens)
 * Use this when an endpoint should be accessible by any authenticated request
 */
export async function requireUserAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): Promise<void> {
    await authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        // Accept both user and service authentication
        if (!req.isServiceAuth && !req.user) {
            next(new UnauthorizedError('Authentication required'));
            return;
        }

        next();
    });
}

/**
 * Middleware to require admin user authentication (temporarily copies requireUserAuth logic)
 * TODO: Add actual admin role checking
 */
export async function requireAdminUserAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): Promise<void> {
    await authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        // Accept both user and service authentication
        if (!req.isServiceAuth && !req.user) {
            next(new UnauthorizedError('Authentication required'));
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
export async function optionalAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): Promise<void> {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
        // No auth header, continue without authentication
        next();
        return;
    }

    // If auth header is present, validate it
    await authMiddleware(req, res, next);
}
