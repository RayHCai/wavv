import {
    SendMessageCommand,
    SendMessageBatchCommand,
    SendMessageBatchRequestEntry,
} from '@aws-sdk/client-sqs';

import { sqsClient, SQS_QUEUE_URL } from '@/lib/sqs';
import { logger } from '@/utils/logger';

export interface PublishMessageParams<T = any> {
    messageType: string;
    data: T;
    delaySeconds?: number; // Optional delay in seconds (0-900)
    messageAttributes?: Record<string, string>; // Optional message attributes
    queueUrl?: string; // Optional custom queue URL (defaults to SQS_QUEUE_URL)
}

export interface BatchMessageResult<T = any> {
    successful: Array<{
        messageId: string;
        message: PublishMessageParams<T>;
    }>;
    failed: Array<{
        message: PublishMessageParams<T>;
        error: string;
        code?: string;
    }>;
}

export class SQSService {
    /**
     * Publish a message to the SQS queue
     */
    static async publishMessage<T = any>({
        messageType,
        data,
        delaySeconds = 0,
        messageAttributes = {},
        queueUrl,
    }: PublishMessageParams<T>): Promise<string> {
        try {
            // Use provided queue URL or default to SQS_QUEUE_URL
            const targetQueueUrl = queueUrl || SQS_QUEUE_URL;

            // Create the message body with type and data
            const messageBody = JSON.stringify({
                type: messageType,
                data,
                timestamp: new Date().toISOString(),
            });

            // Convert string attributes to SQS message attribute format
            const formattedAttributes: Record<string, any> = {};
            for (const [key, value] of Object.entries(messageAttributes)) {
                formattedAttributes[key] = {
                    DataType: 'String',
                    StringValue: value,
                };
            }

            // Add messageType as a message attribute for easier filtering
            formattedAttributes['MessageType'] = {
                DataType: 'String',
                StringValue: messageType,
            };

            const command = new SendMessageCommand({
                QueueUrl: targetQueueUrl,
                MessageBody: messageBody,
                DelaySeconds: delaySeconds,
                MessageAttributes: formattedAttributes,
            });

            const response = await sqsClient.send(command);

            logger.info(
                `Message published successfully to SQS: ${messageType}`,
                {
                    messageId: response.MessageId,
                    messageType,
                    queueUrl: targetQueueUrl,
                },
            );

            return response.MessageId!;
        }
        catch (error) {
            logger.error(
                `Error publishing message to SQS: ${messageType}`,
                error,
            );
            throw error;
        }
    }

    /**
     * Publish multiple messages to the SQS queue in batches
     * SQS supports up to 10 messages per batch
     * Returns information about successful and failed messages
     */
    static async publishBatchMessages<T = any>(
        messages: PublishMessageParams<T>[],
    ): Promise<BatchMessageResult<T>> {
        try {
            if (messages.length === 0) {
                logger.warn('publishBatchMessages called with empty array');
                return { successful: [], failed: [] };
            }

            const results: BatchMessageResult<T> = {
                successful: [],
                failed: [],
            };

            // Process in chunks of 10 (SQS batch limit)
            const BATCH_SIZE = 10;
            for (let i = 0; i < messages.length; i += BATCH_SIZE) {
                const batch = messages.slice(i, i + BATCH_SIZE);

                // Convert messages to SQS batch format
                const entries: SendMessageBatchRequestEntry[] = batch.map(
                    (msg, index) => {
                        const messageBody = JSON.stringify({
                            type: msg.messageType,
                            data: msg.data,
                            timestamp: new Date().toISOString(),
                        });

                        // Convert string attributes to SQS message attribute format
                        const formattedAttributes: Record<string, any> = {};
                        if (msg.messageAttributes) {
                            for (const [key, value] of Object.entries(
                                msg.messageAttributes,
                            )) {
                                formattedAttributes[key] = {
                                    DataType: 'String',
                                    StringValue: value,
                                };
                            }
                        }

                        // Add messageType as a message attribute
                        formattedAttributes['MessageType'] = {
                            DataType: 'String',
                            StringValue: msg.messageType,
                        };

                        return {
                            Id: `${i + index}`, // Unique ID for this batch
                            MessageBody: messageBody,
                            DelaySeconds: msg.delaySeconds || 0,
                            MessageAttributes: formattedAttributes,
                        };
                    },
                );

                const command = new SendMessageBatchCommand({
                    // TODO: This should accept a custom URL as well
                    QueueUrl: SQS_QUEUE_URL,
                    Entries: entries,
                });

                const response = await sqsClient.send(command);

                // Process successful messages
                if (response.Successful) {
                    for (const success of response.Successful) {
                        const originalIndex = parseInt(success.Id!);
                        const originalMessage = messages[originalIndex];
                        results.successful.push({
                            messageId: success.MessageId!,
                            message: originalMessage,
                        });
                    }
                }

                // Process failed messages
                if (response.Failed) {
                    for (const failure of response.Failed) {
                        const originalIndex = parseInt(failure.Id!);
                        const originalMessage = messages[originalIndex];
                        results.failed.push({
                            message: originalMessage,
                            error: failure.Message || 'Unknown error',
                            code: failure.Code,
                        });
                    }
                }
            }

            logger.info('Batch message publish completed', {
                totalMessages: messages.length,
                successful: results.successful.length,
                failed: results.failed.length,
            });

            return results;
        }
        catch (error) {
            logger.error('Error publishing batch messages to SQS', error);
            throw error;
        }
    }
}

export const sqsService = new SQSService();
