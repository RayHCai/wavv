import { SendMessageCommand } from '@aws-sdk/client-sqs';

import { sqsClient, SQS_QUEUE_URL } from '@/lib/sqs';
import { logger } from '@/utils/logger';

export interface PublishMessageParams<T = any> {
    messageType: string;
    data: T;
    delaySeconds?: number; // Optional delay in seconds (0-900)
    messageAttributes?: Record<string, string>; // Optional message attributes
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
    }: PublishMessageParams<T>): Promise<string> {
        try {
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
                QueueUrl: SQS_QUEUE_URL,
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
}

export const sqsService = new SQSService();
