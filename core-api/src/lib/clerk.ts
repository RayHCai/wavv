import { createClerkClient } from '@clerk/backend';
import { config } from '@/config/env';

export const clerkClient = createClerkClient({
    secretKey: config.auth.clerkSecretKey,
});
