import { Router } from 'express';
import { UserController } from '@/controllers/user.controller';
import { validate } from '@/middleware/validate';
import { asyncHandler } from '@/utils/asyncHandler';
import { z } from 'zod';

// After running `yarn prisma:generate`, these will be auto-generated from Prisma schema
// import { UserCreateInputSchema, UserUpdateInputSchema } from '@/generated/zod';

const router = Router();
const userController = new UserController();

// Validation schemas
// Once generated, you can replace these with the auto-generated schemas:
// const createUserSchema = z.object({ body: UserCreateInputSchema });
// const updateUserSchema = z.object({ body: UserUpdateInputSchema.partial(), params: z.object({ id: z.string() }) });

const createUserSchema = z.object({
    body: z.object({
        email: z.string().email(),
        name: z.string().min(2),
        password: z.string().min(8),
        role: z.string().optional(),
    }),
});

const updateUserSchema = z.object({
    body: z.object({
        email: z.string().email().optional(),
        name: z.string().min(2).optional(),
        role: z.string().optional(),
    }),
    params: z.object({
        id: z.string(),
    }),
});

const getUserSchema = z.object({
    params: z.object({
        id: z.string(),
    }),
});

// Routes
router.get('/', asyncHandler(userController.getAll.bind(userController)));
router.get(
    '/:id',
    validate(getUserSchema),
    asyncHandler(userController.getById.bind(userController)),
);
router.post(
    '/',
    validate(createUserSchema),
    asyncHandler(userController.create.bind(userController)),
);
router.patch(
    '/:id',
    validate(updateUserSchema),
    asyncHandler(userController.update.bind(userController)),
);
router.delete(
    '/:id',
    validate(getUserSchema),
    asyncHandler(userController.delete.bind(userController)),
);

export default router;
