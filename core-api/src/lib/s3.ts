import { S3Client } from '@aws-sdk/client-s3';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

// Initialize S3 Client
export const s3Client = new S3Client({
    region: config.aws.region,
    credentials: {
        accessKeyId: config.aws.accessKeyId,
        secretAccessKey: config.aws.secretAccessKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED', // Only calculate checksums when explicitly requested
});

// Get the S3 bucket name from config
export const S3_BUCKET_NAME = config.aws.s3.bucketName;

// Graceful shutdown for S3 client
export function destroyS3Client() {
    try {
        s3Client.destroy();
        logger.info('S3 client destroyed successfully');
    }
    catch (error) {
        logger.error('Error destroying S3 client', error);
    }
}
