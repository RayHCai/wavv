import { PrismaClient } from '@prisma/client';

interface RoleDefinition {
    name: string;
    description: string;
    permissions: string[];
}

const roles: RoleDefinition[] = [
    {
        name: 'Organization Admin',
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
        name: 'Project Admin',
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
        name: 'Project Member',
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
        name: 'Organization Member',
        description: 'Basic member with view access to organization',
        permissions: ['ORG_VIEW'],
    },
    {
        name: 'Project Guest',
        description: 'Read-only access to projects and tasks',
        permissions: ['PROJECT_VIEW', 'TASK_VIEW'],
    },
];

export async function seedRoles(prisma: PrismaClient) {
    console.log('Seeding roles...');

    // Rename legacy roles that were stored without spaces
    const legacyRenames = [
        { old: 'OrganizationAdmin', new: 'Organization Admin' },
        { old: 'ProjectAdmin', new: 'Project Admin' },
        { old: 'ProjectMember', new: 'Project Member' },
        { old: 'OrganizationMember', new: 'Organization Member' },
        { old: 'ProjectGuest', new: 'Project Guest' },
    ];
    for (const rename of legacyRenames) {
        const legacy = await prisma.role.findFirst({
            where: { name: rename.old },
        });
        if (legacy) {
            await prisma.role.update({
                where: { id: legacy.id },
                data: { name: rename.new },
            });
            console.log(`  ✓ Renamed role: ${rename.old} → ${rename.new}`);
        }
    }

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
