import { DocumentStatusPhase } from '@prisma/client';

import { SQSService } from '@/services/sqs.service';
import { ServiceJobService } from '@/services/service-job.service';
import { logger } from '@/utils/logger';

export interface DispatchDocumentOperationParams {
    documentId: string;
    documentKey: string;
    signedUrl: string;
    organizationId: string;
    filename: string;
    triggeredBy: string;
    sharepointSiteId?: string;
    // Operation-specific
    messageType: string;
    queueUrl: string;
    parentJobName: string;
    childJobName: string;
    parentJobDescription: string;
    childJobDescription: string;
    documentStatusPhase: DocumentStatusPhase;
    extraMessageData?: Record<string, any>;
}

export interface DispatchDocumentOperationResult {
    messageId: string;
    parentJobId: string;
    childJobId: string;
}

export class DocumentQueueService {
    /**
     * Creates parent + child service jobs, publishes an SQS message,
     * and rolls back job statuses on SQS failure.
     */
    static async dispatchDocumentOperation(
        params: DispatchDocumentOperationParams,
    ): Promise<DispatchDocumentOperationResult> {
        const {
            documentId,
            documentKey,
            signedUrl,
            organizationId,
            filename,
            triggeredBy,
            sharepointSiteId,
            messageType,
            queueUrl,
            parentJobName,
            childJobName,
            parentJobDescription,
            childJobDescription,
            documentStatusPhase,
            extraMessageData,
        } = params;

        // 1. Create parent + child service jobs
        const parentResult = await ServiceJobService.createServiceJob({
            jobName: parentJobName,
            description: parentJobDescription,
            triggeredBy,
            organizationId,
            documentId,
            sharepointSiteId,
        });
        const parentJob = parentResult.job;

        const childResult = await ServiceJobService.createServiceJob({
            jobName: childJobName,
            description: childJobDescription,
            triggeredBy,
            organizationId,
            documentId,
            parentJobId: parentJob.id,
            documentStatusPhase,
        });
        const childJob = childResult.job;

        logger.info('Created parent and child jobs for document operation', {
            documentId,
            parentJobId: parentJob.id,
            childJobId: childJob.id,
            messageType,
        });

        // 2. Publish SQS message
        let messageId: string;
        try {
            messageId = await SQSService.publishMessage({
                messageType,
                data: {
                    documentId,
                    documentKey,
                    documentUrl: signedUrl,
                    parentJobId: parentJob.id,
                    childJobId: childJob.id,
                    organizationId,
                    filename,
                    ...extraMessageData,
                },
                queueUrl,
                messageGroupId: documentId,
            });

            logger.info('Document operation published to SQS', {
                documentId,
                messageId,
                messageType,
                parentJobId: parentJob.id,
                childJobId: childJob.id,
            });
        }
        catch (sqsError) {
            // Roll back: mark both jobs as FAILED
            logger.error('Failed to publish document operation to SQS', {
                error: sqsError,
                documentId,
                messageType,
            });

            try {
                await ServiceJobService.updateJobStatus(childJob.id, 'FAILED');
                await ServiceJobService.updateJobStatus(parentJob.id, 'FAILED');
            }
            catch (updateError) {
                logger.error('Failed to update job status after SQS error', {
                    error: updateError,
                    childJobId: childJob.id,
                    parentJobId: parentJob.id,
                });
            }

            throw sqsError;
        }

        return {
            messageId,
            parentJobId: parentJob.id,
            childJobId: childJob.id,
        };
    }
}
