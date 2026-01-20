import { PrismaClient } from '@prisma/client';

interface RoleDefinition {
    name: string;
    description: string;
    permissions: string[];
}

const roles: RoleDefinition[] = [
    {
        name: 'OrganizationAdmin',
        description:
            'Full administrative access to organization settings and members',
        permissions: [
            'ORG_VIEW',
            'ORG_EDIT',
            'ORG_DELETE',
            'ORG_MANAGE_MEMBERS',
        ],
    },
    {
        name: 'ProjectAdmin',
        description: 'Full access to projects and tasks',
        permissions: [
            'PROJECT_VIEW',
            'PROJECT_EDIT',
            'PROJECT_DELETE',
            'PROJECT_MANAGE_MEMBERS',
            'TASK_VIEW',
            'TASK_CREATE',
            'TASK_EDIT',
            'TASK_DELETE',
        ],
    },
    {
        name: 'ProjectMember',
        description: 'Can view projects and manage all tasks',
        permissions: [
            'PROJECT_VIEW',
            'TASK_VIEW',
            'TASK_CREATE',
            'TASK_EDIT',
            'TASK_DELETE',
        ],
    },
    {
        name: 'OrganizationMember',
        description: 'Basic member with view access to organization',
        permissions: ['ORG_VIEW'],
    },
    {
        name: 'ProjectGuest',
        description: 'Read-only access to projects and tasks',
        permissions: ['PROJECT_VIEW', 'TASK_VIEW'],
    },
];

export async function seedRoles(prisma: PrismaClient) {
    console.log('Seeding roles...');

    for (const roleDef of roles) {
        // Fetch the permission records
        const permissions = await prisma.permission.findMany({
            where: {
                key: {
                    in: roleDef.permissions,
                },
            },
        });

        // Check if all required permissions exist
        if (permissions.length !== roleDef.permissions.length) {
            const foundKeys = permissions.map((p) => p.key);
            const missingKeys = roleDef.permissions.filter(
                (k) => !foundKeys.includes(k),
            );
            console.warn(
                `  ⚠ Warning: Missing permissions for role ${roleDef.name}: ${missingKeys.join(', ')}`,
            );
        }

        // Check if the role already exists
        const existingRole = await prisma.role.findFirst({
            where: { name: roleDef.name },
        });

        let role;
        if (existingRole) {
            // Update existing role
            role = await prisma.role.update({
                where: { id: existingRole.id },
                data: {
                    description: roleDef.description,
                    permissions: {
                        set: permissions.map((p) => ({ id: p.id })),
                    },
                },
                include: {
                    permissions: true,
                },
            });
            console.log(
                `  ✓ Role updated: ${role.name} (${role.permissions.length} permissions)`,
            );
        }
        else {
            // Create new role
            role = await prisma.role.create({
                data: {
                    name: roleDef.name,
                    description: roleDef.description,
                    permissions: {
                        connect: permissions.map((p) => ({ id: p.id })),
                    },
                },
                include: {
                    permissions: true,
                },
            });
            console.log(
                `  ✓ Role created: ${role.name} (${role.permissions.length} permissions)`,
            );
        }
    }

    console.log(`✓ Successfully seeded ${roles.length} roles`);
}
