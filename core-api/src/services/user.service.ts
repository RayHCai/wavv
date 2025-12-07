import { prisma } from '@/lib/prisma';

import { logger } from '@/utils/logger';
import { EncryptionUtil } from '@/utils/encryption';

export interface CreateUserParams {
    clerkId: string;
    email: string;
    firstName?: string;
    lastName?: string;
}

export interface UpdateUserParams {
    firstName?: string;
    lastName?: string;
}

export class UserService {
    /**
     * Find a user by Clerk ID
     * Returns null if user doesn't exist
     */
    static async findUserByClerkId(clerkId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { clerkId },
            });

            return user;
        }
        catch (error) {
            logger.error('Error finding user by Clerk ID', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Create a new user
     */
    static async createUser(params: CreateUserParams) {
        try {
            const user = await prisma.user.create({
                data: {
                    clerkId: params.clerkId,
                    email: params.email,
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
            });

            logger.info('Created new user', {
                userId: user.id,
                clerkId: params.clerkId,
                email: params.email,
            });

            return user;
        }
        catch (error) {
            logger.error('Error creating user', {
                error,
                clerkId: params.clerkId,
                email: params.email,
            });
            throw error;
        }
    }

    /**
     * Update user profile
     */
    static async updateUser(clerkId: string, params: UpdateUserParams) {
        try {
            const user = await prisma.user.update({
                where: { clerkId },
                data: {
                    firstName: params.firstName,
                    lastName: params.lastName,
                },
            });

            logger.info('Updated user profile', {
                userId: user.id,
                clerkId,
            });

            return user;
        }
        catch (error) {
            logger.error('Error updating user', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Get user by database ID
     */
    static async getUserById(userId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
            });

            return user;
        }
        catch (error) {
            logger.error('Error getting user by ID', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Update user's encrypted refresh token
     */
    static async updateRefreshToken(clerkId: string, refreshToken: string) {
        try {
            // Encrypt the refresh token before storing
            const encryptedToken = EncryptionUtil.encrypt(refreshToken);

            const user = await prisma.user.update({
                where: { clerkId },
                data: {
                    refreshToken: encryptedToken,
                },
            });

            logger.info('Updated user refresh token', {
                userId: user.id,
                clerkId,
            });

            return user;
        }
        catch (error) {
            logger.error('Error updating user refresh token', {
                error,
                clerkId,
            });
            throw error;
        }
    }

    /**
     * Update user's selected SharePoint sites
     */
    static async updateSelectedSharePointSites(
        userId: string,
        sites: Array<{ id: string; name: string; webUrl: string }>,
    ) {
        try {
            const user = await prisma.user.update({
                where: { id: userId },
                data: {
                    selectedSharePointSites: sites,
                },
            });

            logger.info('Updated user selected SharePoint sites', {
                userId: user.id,
                siteCount: sites.length,
            });

            return user;
        }
        catch (error) {
            logger.error('Error updating user selected SharePoint sites', {
                error,
                userId,
            });
            throw error;
        }
    }
}
