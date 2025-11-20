import { NotFoundError } from '@/utils/errors';
import { prisma } from '@/lib/prisma';
import type { User, Prisma } from '@prisma/client';

export class UserService {
    async getAll(page: number, limit: number) {
        const skip = (page - 1) * limit;

        const [users, total] = await Promise.all([
            prisma.user.findMany({
                skip,
                take: limit,
                select: {
                    id: true,
                    email: true,
                    name: true,
                    role: true,
                    createdAt: true,
                    updatedAt: true,
                    // Exclude password from response
                },
            }),
            prisma.user.count(),
        ]);

        return { users, total };
    }

    async getById(id: string) {
        const user = await prisma.user.findUnique({
            where: { id },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                createdAt: true,
                updatedAt: true,
                // Exclude password from response
            },
        });

        if (!user) {
            throw new NotFoundError('User not found');
        }

        return user;
    }

    async create(data: Prisma.UserCreateInput) {
        // In production, hash the password before storing
        const user = await prisma.user.create({
            data,
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                createdAt: true,
                updatedAt: true,
                // Exclude password from response
            },
        });

        return user;
    }

    async update(id: string, data: Prisma.UserUpdateInput) {
        // Check if user exists
        await this.getById(id);

        const user = await prisma.user.update({
            where: { id },
            data,
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                createdAt: true,
                updatedAt: true,
                // Exclude password from response
            },
        });

        return user;
    }

    async delete(id: string) {
        // Check if user exists
        await this.getById(id);

        await prisma.user.delete({
            where: { id },
        });
    }
}
