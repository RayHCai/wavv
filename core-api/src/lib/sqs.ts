import { SQSClient } from '@aws-sdk/client-sqs';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

// Initialize SQS Client
export const sqsClient = new SQSClient({
    region: config.aws.region,
    credentials: {
        accessKeyId: config.aws.accessKeyId,
        secretAccessKey: config.aws.secretAccessKey,
    },
});

// Get the SQS queue URL from config
export const SQS_SHAREPOINT_SYNC_QUEUE_URL =
    config.aws.sqs.sharepointSyncQueueUrl;

// Graceful shutdown for SQS client
export function destroySQSClient() {
    try {
        sqsClient.destroy();
        logger.info('SQS client destroyed successfully');
    }
    catch (error) {
        logger.error('Error destroying SQS client', error);
    }
}
