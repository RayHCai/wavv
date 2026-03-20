import dotenv from 'dotenv';
import path from 'path';

// Check if "local" argument is passed (e.g., yarn run dev local)
const isLocalMode =
    process.env.USE_LOCAL_AWS === 'true' || process.argv.includes('local');

// Always load .env as base configuration
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

// Load .env.development to override S3/SQS with AWS hosted values (unless local mode)
if (!isLocalMode) {
    dotenv.config({
        path: path.resolve(process.cwd(), '.env.development'),
        override: true,
    });

    // Load .env.development.local for local developer overrides (highest priority)
    dotenv.config({
        path: path.resolve(process.cwd(), '.env.development.local'),
        override: true,
    });
}
else {
    console.log('🏠 Running in local mode (using localstack endpoints)');
}

interface EnvConfig {
    NODE_ENV: 'development' | 'production' | 'test';
    PORT: string;
    DATABASE_URL: string;
    CORS_ORIGIN: string;
    RATE_LIMIT_WINDOW_MS: string;
    RATE_LIMIT_MAX_REQUESTS: string;
    LOG_LEVEL: 'info' | 'warn' | 'error' | 'debug';
    AWS_REGION: string;
    AWS_ACCESS_KEY_ID: string;
    AWS_SECRET_ACCESS_KEY: string;
    AWS_S3_BUCKET_NAME: string;
    AWS_SQS_SHAREPOINT_SYNC_QUEUE_URL: string;
    AWS_SQS_CHAT_MESSAGE_QUEUE_URL: string;
    AWS_SQS_REEMBED_QUEUE_URL: string;
    AWS_SQS_REPROCESS_QUEUE_URL: string;
    AWS_SQS_DELETION_QUEUE_URL: string;
    CORE_API_SERVICE_SECRET: string;
    WORKER_SERVICE_SECRET: string;
    CLERK_SECRET_KEY: string;
    AZURE_CLIENT_ID: string;
    AZURE_CLIENT_SECRET: string;
    AZURE_TENANT_ID: string;
    FRONTEND_URL: string;
    WORKER_SERVICE_BASE_URL: string;
    RESEND_API_KEY: string;
    FROM_EMAIL: string;
    AGENT_ORCHESTRATOR_SERVICE_URL: string;
    AGENT_ORCHESTRATOR_SERVICE_SECRET: string;
}

function parseEnv(): EnvConfig {
    const requiredEnvVars = [
        'DATABASE_URL',
        'AWS_REGION',
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
        'AWS_S3_BUCKET_NAME',
        'AWS_SQS_SHAREPOINT_SYNC_QUEUE_URL',
        'AWS_SQS_CHAT_MESSAGE_QUEUE_URL',
        'AWS_SQS_REEMBED_QUEUE_URL',
        'AWS_SQS_REPROCESS_QUEUE_URL',
        'AWS_SQS_DELETION_QUEUE_URL',
        'CORE_API_SERVICE_SECRET',
        'WORKER_SERVICE_SECRET',
        'CLERK_SECRET_KEY',
        'AZURE_CLIENT_ID',
        'AZURE_CLIENT_SECRET',
        'AZURE_TENANT_ID',
        'FRONTEND_URL',
        'WORKER_SERVICE_BASE_URL',
        'RESEND_API_KEY',
        'FROM_EMAIL',
        'AGENT_ORCHESTRATOR_SERVICE_URL',
        'AGENT_ORCHESTRATOR_SERVICE_SECRET',
    ];

    for (const envVar of requiredEnvVars) {
        if (!process.env[envVar]) {
            console.error(
                `❌ Missing required environment variable: ${envVar}`,
            );
            process.exit(1);
        }
    }

    const nodeEnv = process.env.NODE_ENV || 'development';
    if (!['development', 'production', 'test'].includes(nodeEnv)) {
        console.error(
            `❌ Invalid NODE_ENV: ${nodeEnv}. Must be development, production, or test.`,
        );
        process.exit(1);
    }

    const logLevel = process.env.LOG_LEVEL || 'info';
    if (!['info', 'warn', 'error', 'debug'].includes(logLevel)) {
        console.error(
            `❌ Invalid LOG_LEVEL: ${logLevel}. Must be info, warn, error, or debug.`,
        );
        process.exit(1);
    }

    return {
        NODE_ENV: nodeEnv as 'development' | 'production' | 'test',
        PORT: process.env.PORT || '3000',
        DATABASE_URL: process.env.DATABASE_URL!,
        CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
        RATE_LIMIT_WINDOW_MS: process.env.RATE_LIMIT_WINDOW_MS || '900000',
        RATE_LIMIT_MAX_REQUESTS: process.env.RATE_LIMIT_MAX_REQUESTS || '100',
        LOG_LEVEL: logLevel as 'info' | 'warn' | 'error' | 'debug',
        AWS_REGION: process.env.AWS_REGION!,
        AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID!,
        AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY!,
        AWS_S3_BUCKET_NAME: process.env.AWS_S3_BUCKET_NAME!,
        AWS_SQS_SHAREPOINT_SYNC_QUEUE_URL:
            process.env.AWS_SQS_SHAREPOINT_SYNC_QUEUE_URL!,
        AWS_SQS_CHAT_MESSAGE_QUEUE_URL:
            process.env.AWS_SQS_CHAT_MESSAGE_QUEUE_URL!,
        AWS_SQS_REEMBED_QUEUE_URL: process.env.AWS_SQS_REEMBED_QUEUE_URL!,
        AWS_SQS_REPROCESS_QUEUE_URL: process.env.AWS_SQS_REPROCESS_QUEUE_URL!,
        AWS_SQS_DELETION_QUEUE_URL: process.env.AWS_SQS_DELETION_QUEUE_URL!,
        CORE_API_SERVICE_SECRET: process.env.CORE_API_SERVICE_SECRET!,
        WORKER_SERVICE_SECRET: process.env.WORKER_SERVICE_SECRET!,
        CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY!,
        AZURE_CLIENT_ID: process.env.AZURE_CLIENT_ID!,
        AZURE_CLIENT_SECRET: process.env.AZURE_CLIENT_SECRET!,
        AZURE_TENANT_ID: process.env.AZURE_TENANT_ID!,
        FRONTEND_URL: process.env.FRONTEND_URL!,
        WORKER_SERVICE_BASE_URL: process.env.WORKER_SERVICE_BASE_URL!,
        RESEND_API_KEY: process.env.RESEND_API_KEY!,
        FROM_EMAIL: process.env.FROM_EMAIL!,
        AGENT_ORCHESTRATOR_SERVICE_URL:
            process.env.AGENT_ORCHESTRATOR_SERVICE_URL!,
        AGENT_ORCHESTRATOR_SERVICE_SECRET:
            process.env.AGENT_ORCHESTRATOR_SERVICE_SECRET!,
    };
}

export const env = parseEnv();

export const config = {
    env: env.NODE_ENV,
    port: parseInt(env.PORT, 10),
    databaseUrl: env.DATABASE_URL,
    cors: {
        origin: env.CORS_ORIGIN,
    },
    rateLimit: {
        windowMs: parseInt(env.RATE_LIMIT_WINDOW_MS, 10),
        max: parseInt(env.RATE_LIMIT_MAX_REQUESTS, 10),
    },
    logLevel: env.LOG_LEVEL,
    isDevelopment: env.NODE_ENV === 'development',
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    aws: {
        region: env.AWS_REGION,
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        s3: {
            bucketName: env.AWS_S3_BUCKET_NAME,
        },
        sqs: {
            sharepointSyncQueueUrl: env.AWS_SQS_SHAREPOINT_SYNC_QUEUE_URL,
            chatMessageQueueUrl: env.AWS_SQS_CHAT_MESSAGE_QUEUE_URL,
            reembedQueueUrl: env.AWS_SQS_REEMBED_QUEUE_URL,
            reprocessQueueUrl: env.AWS_SQS_REPROCESS_QUEUE_URL,
            deletionQueueUrl: env.AWS_SQS_DELETION_QUEUE_URL,
        },
    },
    auth: {
        coreApiServiceSecret: env.CORE_API_SERVICE_SECRET,
        workerServiceSecret: env.WORKER_SERVICE_SECRET,
        clerkSecretKey: env.CLERK_SECRET_KEY,
    },
    azure: {
        clientId: env.AZURE_CLIENT_ID,
        clientSecret: env.AZURE_CLIENT_SECRET,
        tenantId: env.AZURE_TENANT_ID,
    },
    frontendUrl: env.FRONTEND_URL,
    workerService: {
        baseUrl: env.WORKER_SERVICE_BASE_URL,
    },
    email: {
        resendApiKey: env.RESEND_API_KEY,
        fromEmail: env.FROM_EMAIL,
    },
    agentOrchestrator: {
        baseUrl: env.AGENT_ORCHESTRATOR_SERVICE_URL,
        serviceSecret: env.AGENT_ORCHESTRATOR_SERVICE_SECRET,
    },
    admin: {
        /** Comma-separated list of Clerk user IDs that are super-admins */
        superAdminClerkIds: (process.env.SUPER_ADMIN_CLERK_IDS || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
    },
};
