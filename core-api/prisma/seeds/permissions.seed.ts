import { PrismaClient } from '@prisma/client';

const permissions = [
    'ORG_VIEW',
    'ORG_EDIT',
    'ORG_DELETE',
    'ORG_MANAGE_MEMBERS',

    'PROJECT_VIEW',
    'PROJECT_EDIT',
    'PROJECT_DELETE',
    'PROJECT_MANAGE_MEMBERS',

    'TASK_VIEW',
    'TASK_CREATE',
    'TASK_EDIT',
    'TASK_DELETE',
];

export async function seedPermissions(prisma: PrismaClient) {
    console.log('Seeding permissions...');

    for (const key of permissions) {
        await prisma.permission.upsert({
            where: { key },
            update: {},
            create: { key },
        });
        console.log(`  ✓ Permission created/updated: ${key}`);
    }

    console.log(`✓ Successfully seeded ${permissions.length} permissions`);
}
