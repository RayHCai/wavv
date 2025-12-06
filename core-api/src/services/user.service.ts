import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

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
     * Find or create a user from Clerk authentication
     * This ensures users are synced to our database
     */
    static async findOrCreateUser(params: CreateUserParams) {
        try {
            // Try to find existing user by Clerk ID
            let user = await prisma.user.findUnique({
                where: { clerkId: params.clerkId },
            });

            if (user) {
                // Update email if it changed in Clerk
                if (user.email !== params.email) {
                    user = await prisma.user.update({
                        where: { id: user.id },
                        data: { email: params.email },
                    });
                }
                return user;
            }

            // Try to find by email (in case Clerk ID changed)
            const existingUser = await prisma.user.findUnique({
                where: { email: params.email },
            });

            if (existingUser) {
                // Update Clerk ID if it changed
                user = await prisma.user.update({
                    where: { id: existingUser.id },
                    data: { clerkId: params.clerkId },
                });
                return user;
            }

            // Create new user
            user = await prisma.user.create({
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
            logger.error('Error finding or creating user', {
                error,
                clerkId: params.clerkId,
                email: params.email,
            });
            throw error;
        }
    }

    /**
     * Get user by Clerk ID
     */
    static async getUserByClerkId(clerkId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { clerkId },
                include: {
                    connections: {
                        where: { isActive: true },
                        orderBy: { createdAt: 'desc' },
                    },
                },
            });

            return user;
        }
        catch (error) {
            logger.error('Error getting user by Clerk ID', {
                error,
                clerkId,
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
                include: {
                    connections: {
                        where: { isActive: true },
                        orderBy: { createdAt: 'desc' },
                    },
                },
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
}
