import { SQSClient } from '@aws-sdk/client-sqs';
import { config } from '@/config/env';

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
