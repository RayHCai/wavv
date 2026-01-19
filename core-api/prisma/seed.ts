import { PrismaClient } from '@prisma/client';
import { seedPermissions } from './seeds/permissions.seed';
import { seedRoles } from './seeds/roles.seed';

const prisma = new PrismaClient();

async function main() {
    console.log('Starting database seeding...\n');

    try {
        // Run all seed functions
        await seedPermissions(prisma);
        console.log(''); // Empty line for better readability
        await seedRoles(prisma);

        console.log('\n✓ Database seeding completed successfully!');
    }
    catch (error) {
        console.error('\n✗ Error during seeding:', error);
        throw error;
    }
}

main()
    .catch((error) => {
        console.error(error);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
