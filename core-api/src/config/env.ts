import dotenv from 'dotenv';

dotenv.config();

interface EnvConfig {
    NODE_ENV: 'development' | 'production' | 'test';
    PORT: string;
    DATABASE_URL: string;
    CORS_ORIGIN: string;
    RATE_LIMIT_WINDOW_MS: string;
    RATE_LIMIT_MAX_REQUESTS: string;
    LOG_LEVEL: 'info' | 'warn' | 'error' | 'debug';
}

const parseEnv = (): EnvConfig => {
    const requiredEnvVars = ['DATABASE_URL'];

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
    };
};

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
};
