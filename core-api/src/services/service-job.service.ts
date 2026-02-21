import {
    ServiceJobStatus,
    DocumentStatus,
    DocumentStatusPhase,
    JobSourceType,
} from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import {
    trackOptimisticLockConflict,
    trackJobStatusUpdate,
    trackDocumentStateTransition,
    trackInvalidStateTransition,
    trackJobCreation,
    trackRetryExhaustion,
} from '../utils/metrics';

// Custom error for optimistic locking conflicts
class OptimisticLockError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'OptimisticLockError';
    }
}

/**
 * Hash a string to a BigInt for use as PostgreSQL advisory lock ID.
 * Uses a simple hash algorithm to create a deterministic 64-bit integer.
 */
function hashStringToInt64(str: string): bigint {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash = hash & hash; // Convert to 32bit integer
    }
    // Convert to BigInt and ensure it's positive (advisory locks use signed int64)
    return BigInt(Math.abs(hash));
}

// Valid document status transitions
const VALID_TRANSITIONS: Record<DocumentStatus, DocumentStatus[]> = {
    UPLOADING: [DocumentStatus.PROCESSING, DocumentStatus.FAILED],
    PROCESSING: [
        DocumentStatus.EMBEDDING,
        DocumentStatus.FAILED,
        DocumentStatus.FAILED_PROCESSING,
    ],
    EMBEDDING: [
        DocumentStatus.READY,
        DocumentStatus.FAILED,
        DocumentStatus.FAILED_EMBEDDING,
    ],
    READY: [DocumentStatus.PROCESSING], // Allow re-processing
    FAILED: [DocumentStatus.PROCESSING], // Allow re-processing from failed state
    FAILED_CORRUPTED: [DocumentStatus.PROCESSING], // Allow re-processing
    FAILED_UNSUPPORTED: [DocumentStatus.PROCESSING], // Allow re-processing
    FAILED_TOO_LARGE: [DocumentStatus.PROCESSING], // Allow re-processing
    FAILED_PROCESSING: [DocumentStatus.PROCESSING], // Allow retry
    FAILED_EMBEDDING: [DocumentStatus.PROCESSING], // Allow retry
    DELETING: [DocumentStatus.DELETED], // Can transition to DELETED after cleanup
    DELETED: [], // Terminal state
};

function validateTransition(
    current: DocumentStatus,
    target: DocumentStatus,
): boolean {
    // Idempotent: same state is always valid
    if (current === target) return true;
    return VALID_TRANSITIONS[current]?.includes(target) ?? false;
}

/**
 * Configuration map for document status transitions based on job phase and status.
 * Maps (DocumentStatusPhase, ServiceJobStatus) → Target DocumentStatus
 *
 * To add new phases or statuses:
 * 1. Add a new DocumentStatusPhase key
 * 2. Define the ServiceJobStatus → DocumentStatus mapping
 * 3. Update VALID_TRANSITIONS if needed
 */
type DocumentStatusTransitionMap = {
    [phase in DocumentStatusPhase]?: {
        [jobStatus in ServiceJobStatus]?: DocumentStatus;
    };
};

const DOCUMENT_STATUS_TRANSITIONS: DocumentStatusTransitionMap = {
    UPLOADING: {
        [ServiceJobStatus.IN_PROGRESS]: DocumentStatus.UPLOADING,
        [ServiceJobStatus.COMPLETED]: DocumentStatus.PROCESSING,
        [ServiceJobStatus.FAILED]: DocumentStatus.FAILED,
    },
    PROCESSING: {
        [ServiceJobStatus.IN_PROGRESS]: DocumentStatus.PROCESSING,
        [ServiceJobStatus.COMPLETED]: DocumentStatus.EMBEDDING,
        [ServiceJobStatus.FAILED]: DocumentStatus.FAILED,
    },
    EMBEDDING: {
        [ServiceJobStatus.IN_PROGRESS]: DocumentStatus.EMBEDDING,
        [ServiceJobStatus.COMPLETED]: DocumentStatus.READY,
        [ServiceJobStatus.FAILED]: DocumentStatus.FAILED,
    },
};

/**
 * Get the target document status based on job phase and status.
 * Returns null if no transition is defined for the given combination.
 */
function getTargetDocumentStatus(
    phase: DocumentStatusPhase | null,
    jobStatus: ServiceJobStatus,
): DocumentStatus | null {
    if (!phase) return null;
    return DOCUMENT_STATUS_TRANSITIONS[phase]?.[jobStatus] ?? null;
}

export interface CreateServiceJobParams {
    taskName: string;
    description: string;
    triggeredBy: string; // User ID or system identifier
    organizationId: string;
    parentTaskId?: string;
    documentId?: string;
    sharepointSiteId?: string; // Optional - for parent tasks
    documentStatusPhase?: DocumentStatusPhase; // Document status phase this job manages
    jobSourceType?: JobSourceType; // What kind of operation this job represents
}

export interface CreateServiceJobResult {
    job: any; // The service job with includes
    wasExisting: boolean; // True if returned existing job, false if created new
}

export interface UpdateServiceJobParams {
    resolved?: boolean;
    status?: ServiceJobStatus;
    documentId?: string;
}

export class ServiceJobService {
    /**
     * Create a new service job (parent or child) with idempotent behavior.
     * Uses PostgreSQL advisory locks to prevent duplicate active jobs for the same document and phase.
     * If a PENDING or IN_PROGRESS job already exists, returns the existing job instead of creating a duplicate.
     * This prevents duplicate processing by worker services.
     */
    static async createServiceJob(
        params: CreateServiceJobParams,
    ): Promise<CreateServiceJobResult> {
        try {
            // Use transaction with advisory lock for atomic check-then-create
            const result = await prisma.$transaction(
                async (tx) => {
                    // For document-related jobs, use advisory lock to prevent race conditions
                    if (params.documentId) {
                        // Create a deterministic lock key from documentId + phase/taskName
                        const lockKey = params.documentStatusPhase
                            ? `${params.documentId}:${params.documentStatusPhase}`
                            : `${params.documentId}:${params.taskName}`;
                        const lockId = hashStringToInt64(lockKey);

                        logger.debug(
                            'Acquiring advisory lock for job creation',
                            {
                                lockKey,
                                lockId: lockId.toString(),
                                documentId: params.documentId,
                                documentStatusPhase: params.documentStatusPhase,
                            },
                        );

                        // Acquire transaction-scoped advisory lock
                        // This lock is automatically released when the transaction completes
                        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;

                        // Now safely check for existing active jobs
                        const existingJob = await tx.serviceJob.findFirst({
                            where: {
                                documentId: params.documentId,
                                taskName: params.taskName,
                                status: {
                                    in: [
                                        ServiceJobStatus.PENDING,
                                        ServiceJobStatus.IN_PROGRESS,
                                    ],
                                },
                            },
                            include: {
                                organization: {
                                    select: {
                                        id: true,
                                        name: true,
                                    },
                                },
                                document: {
                                    select: {
                                        id: true,
                                        filename: true,
                                    },
                                },
                                parentTask: {
                                    select: {
                                        id: true,
                                        taskName: true,
                                    },
                                },
                            },
                        });

                        if (existingJob) {
                            logger.info(
                                'Active job already exists - returning existing job',
                                {
                                    existingJobId: existingJob.id,
                                    documentId: params.documentId,
                                    taskName: params.taskName,
                                    status: existingJob.status,
                                    documentStatusPhase:
                                        params.documentStatusPhase,
                                },
                            );

                            // Track duplicate job attempt (idempotency working)
                            trackJobCreation({
                                jobId: existingJob.id,
                                taskName: params.taskName,
                                documentId: params.documentId,
                                wasExisting: true,
                                phase: params.documentStatusPhase || undefined,
                            });

                            return {
                                job: existingJob,
                                wasExisting: true,
                            };
                        }
                    }

                    // No existing active job found - create new one
                    const newJob = await tx.serviceJob.create({
                        data: {
                            taskName: params.taskName,
                            description: params.description,
                            triggeredBy: params.triggeredBy,
                            organizationId: params.organizationId,
                            ...(params.parentTaskId && {
                                parentTaskId: params.parentTaskId,
                            }),
                            ...(params.documentId && {
                                documentId: params.documentId,
                            }),
                            ...(params.sharepointSiteId && {
                                sharepointSiteId: params.sharepointSiteId,
                            }),
                            ...(params.documentStatusPhase && {
                                documentStatusPhase: params.documentStatusPhase,
                            }),
                            ...(params.jobSourceType && {
                                jobSourceType: params.jobSourceType,
                            }),
                        },
                        include: {
                            organization: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                            document: {
                                select: {
                                    id: true,
                                    filename: true,
                                },
                            },
                            parentTask: {
                                select: {
                                    id: true,
                                    taskName: true,
                                },
                            },
                        },
                    });

                    logger.info('Created new service job', {
                        serviceJobId: newJob.id,
                        taskName: newJob.taskName,
                        organizationId: params.organizationId,
                        parentTaskId: params.parentTaskId,
                        documentId: params.documentId,
                        documentStatusPhase: params.documentStatusPhase,
                    });

                    // Track job creation
                    trackJobCreation({
                        jobId: newJob.id,
                        taskName: newJob.taskName,
                        documentId: params.documentId,
                        wasExisting: false,
                        phase: params.documentStatusPhase || undefined,
                    });

                    return {
                        job: newJob,
                        wasExisting: false,
                    };
                },
                {
                    isolationLevel: 'ReadCommitted',
                    timeout: 5000,
                },
            );

            return result;
        }
        catch (error) {
            logger.error('Error creating service job', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Get a service job by ID
     */
    static async getServiceJobById(serviceJobId: string) {
        try {
            const serviceJob = await prisma.serviceJob.findUnique({
                where: { id: serviceJobId },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    document: {
                        select: {
                            id: true,
                            filename: true,
                        },
                    },
                    parentTask: {
                        select: {
                            id: true,
                            taskName: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                            webUrl: true,
                        },
                    },
                    childTasks: {
                        select: {
                            id: true,
                            taskName: true,
                            status: true,
                            resolved: true,
                        },
                    },
                },
            });

            return serviceJob;
        }
        catch (error) {
            logger.error('Error fetching service job', { error, serviceJobId });
            throw error;
        }
    }

    /**
     * Get all jobs for an organization (nested with parents first and then a sub-list of children)
     */
    static async getJobsByOrganization(organizationId: string) {
        try {
            // Get all parent jobs (jobs without a parent)
            const parentJobs = await prisma.serviceJob.findMany({
                where: {
                    organizationId,
                    parentTaskId: null,
                },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    childTasks: {
                        include: {
                            document: {
                                select: {
                                    id: true,
                                    filename: true,
                                },
                            },
                        },
                        orderBy: {
                            createdAt: 'desc',
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            // Compute derived status for parent jobs based on children
            const jobsWithComputedStatus = parentJobs.map((job) => {
                const computedStatus = this.computeParentStatus(job.childTasks);
                return {
                    ...job,
                    computedStatus,
                };
            });

            logger.info('Fetched jobs by organization', {
                organizationId,
                parentJobsCount: parentJobs.length,
            });

            return jobsWithComputedStatus;
        }
        catch (error) {
            logger.error('Error fetching jobs by organization', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Update a service job
     */
    static async updateServiceJob(
        serviceJobId: string,
        params: UpdateServiceJobParams,
    ) {
        try {
            // Automatically set resolved=true when status is COMPLETED
            const resolved =
                params.status === ServiceJobStatus.COMPLETED
                    ? true
                    : params.resolved;

            const serviceJob = await prisma.serviceJob.update({
                where: { id: serviceJobId },
                data: {
                    ...(resolved !== undefined && {
                        resolved: resolved,
                    }),
                    ...(params.status && {
                        status: params.status,
                    }),
                    ...(params.documentId && {
                        documentId: params.documentId,
                    }),
                },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    document: {
                        select: {
                            id: true,
                            filename: true,
                        },
                    },
                    parentTask: {
                        select: {
                            id: true,
                            taskName: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                            webUrl: true,
                        },
                    },
                },
            });

            logger.info('Updated service job', {
                serviceJobId,
                params,
            });

            return serviceJob;
        }
        catch (error) {
            logger.error('Error updating service job', {
                error,
                serviceJobId,
                params,
            });
            throw error;
        }
    }

    /**
     * Compute parent status from children statuses
     * - completed: All children completed
     * - failed: Any child failed
     * - in_progress: Any child in progress
     * - pending: All children pending
     */
    private static computeParentStatus(
        children: Array<{ status: ServiceJobStatus }>,
    ): ServiceJobStatus {
        if (children.length === 0) {
            return ServiceJobStatus.PENDING;
        }

        const hasFailedChild = children.some(
            (child) => child.status === ServiceJobStatus.FAILED,
        );
        if (hasFailedChild) {
            return ServiceJobStatus.FAILED;
        }

        const hasInProgressChild = children.some(
            (child) => child.status === ServiceJobStatus.IN_PROGRESS,
        );
        if (hasInProgressChild) {
            return ServiceJobStatus.IN_PROGRESS;
        }

        const allCompleted = children.every(
            (child) => child.status === ServiceJobStatus.COMPLETED,
        );
        if (allCompleted) {
            return ServiceJobStatus.COMPLETED;
        }

        return ServiceJobStatus.PENDING;
    }

    /**
     * Get the most recent service job for a document
     */
    static async getMostRecentJobForDocument(documentId: string) {
        try {
            const serviceJob = await prisma.serviceJob.findFirst({
                where: { documentId },
                orderBy: {
                    createdAt: 'desc',
                },
                select: {
                    id: true,
                    status: true,
                    createdAt: true,
                },
            });

            return serviceJob;
        }
        catch (error) {
            logger.error('Error fetching most recent job for document', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Get parent job by SharePoint site ID
     * Returns the most recent parent job for a given SharePoint site
     */
    static async getParentJobBySharePointSiteId(sharepointSiteId: string) {
        try {
            const parentJob = await prisma.serviceJob.findFirst({
                where: {
                    sharepointSiteId,
                    parentTaskId: null,
                },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                            webUrl: true,
                        },
                    },
                    childTasks: {
                        select: {
                            id: true,
                            taskName: true,
                            status: true,
                            resolved: true,
                        },
                        orderBy: {
                            createdAt: 'desc',
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            if (parentJob) {
                logger.info('Found parent job by SharePoint site ID', {
                    sharepointSiteId,
                    serviceJobId: parentJob.id,
                });
            }

            return parentJob;
        }
        catch (error) {
            logger.error('Error fetching parent job by SharePoint site ID', {
                error,
                sharepointSiteId,
            });
            throw error;
        }
    }

    /**
     * Get parent job by document ID
     * Finds the parent job directly by documentId (where parentTaskId is null)
     */
    static async getParentJobByDocumentId(documentId: string) {
        try {
            // Find parent job directly by documentId
            const parentJob = await prisma.serviceJob.findFirst({
                where: {
                    documentId,
                    parentTaskId: null, // Is a parent (no parent of its own)
                },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                            webUrl: true,
                        },
                    },
                    childTasks: {
                        select: {
                            id: true,
                            taskName: true,
                            status: true,
                            resolved: true,
                        },
                        orderBy: {
                            createdAt: 'desc',
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            if (parentJob) {
                logger.info('Found parent job by document ID', {
                    documentId,
                    serviceJobId: parentJob.id,
                });
            }
            else {
                logger.info('No parent job found for document', {
                    documentId,
                });
            }

            return parentJob;
        }
        catch (error) {
            logger.error('Error fetching parent job by document ID', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Update job status by ID with optimistic locking
     * Simpler method specifically for status updates
     * Also updates related document status atomically
     */
    static async updateJobStatus(
        serviceJobId: string,
        status: ServiceJobStatus,
    ) {
        try {
            const maxRetries = 5;
            let attempt = 0;

            while (attempt < maxRetries) {
                try {
                    // Get job with current version
                    const job = await prisma.serviceJob.findUnique({
                        where: { id: serviceJobId },
                        include: { document: true },
                    });

                    if (!job) {
                        throw new Error(`ServiceJob ${serviceJobId} not found`);
                    }

                    const currentVersion = job.version;

                    // Determine target document status using configuration map
                    const documentStatus = getTargetDocumentStatus(
                        job.documentStatusPhase,
                        status,
                    );

                    // Validate state transition if updating document
                    if (job.documentId && job.document && documentStatus) {
                        const isValid = validateTransition(
                            job.document.status,
                            documentStatus,
                        );

                        if (!isValid) {
                            logger.warn(
                                'Invalid document state transition - idempotent no-op',
                                {
                                    jobId: serviceJobId,
                                    documentStatusPhase:
                                        job.documentStatusPhase,
                                    currentDocStatus: job.document.status,
                                    targetDocStatus: documentStatus,
                                    jobStatus: status,
                                },
                            );

                            // Track invalid transition for monitoring
                            trackInvalidStateTransition({
                                documentId: job.documentId,
                                currentStatus: job.document.status,
                                targetStatus: documentStatus,
                                jobId: serviceJobId,
                                phase: job.documentStatusPhase || undefined,
                            });

                            // Return current state without error (idempotent)
                            return job;
                        }
                    }

                    // Use transaction to update both job and document atomically
                    return await prisma.$transaction(async (tx) => {
                        // Update job with version check
                        const updateData: {
                            status: ServiceJobStatus;
                            resolved?: boolean;
                            version: { increment: number };
                        } = {
                            status,
                            version: { increment: 1 },
                        };

                        if (status === ServiceJobStatus.COMPLETED) {
                            updateData.resolved = true;
                        }

                        const updatedJobResult = await tx.serviceJob.updateMany(
                            {
                                where: {
                                    id: serviceJobId,
                                    version: currentVersion,
                                },
                                data: updateData,
                            },
                        );

                        // Check if update succeeded
                        if (updatedJobResult.count === 0) {
                            throw new OptimisticLockError(
                                `Version conflict for job ${serviceJobId}`,
                            );
                        }

                        // Update document status if applicable
                        if (job.documentId && documentStatus) {
                            const updatedDocResult =
                                await tx.document.updateMany({
                                    where: {
                                        id: job.documentId,
                                    },
                                    data: {
                                        status: documentStatus,
                                        updatedAt: new Date(),
                                    },
                                });

                            if (updatedDocResult.count === 0) {
                                throw new OptimisticLockError(
                                    `Version conflict for document ${job.documentId}`,
                                );
                            }

                            logger.info(
                                'Document status transitioned with versioning',
                                {
                                    documentId: job.documentId,
                                    jobId: serviceJobId,
                                    documentStatusPhase:
                                        job.documentStatusPhase,
                                    fromStatus: job.document?.status,
                                    toStatus: documentStatus,
                                },
                            );

                            // Track document state transition
                            trackDocumentStateTransition({
                                documentId: job.documentId,
                                fromStatus: job.document?.status || 'UNKNOWN',
                                toStatus: documentStatus,
                                jobId: serviceJobId,
                                phase: job.documentStatusPhase || undefined,
                            });
                        }

                        // Fetch updated job to return
                        const finalJob = await tx.serviceJob.findUnique({
                            where: { id: serviceJobId },
                            include: {
                                organization: {
                                    select: {
                                        id: true,
                                        name: true,
                                    },
                                },
                                document: {
                                    select: {
                                        id: true,
                                        filename: true,
                                        status: true,
                                    },
                                },
                            },
                        });

                        logger.info('Service job status updated', {
                            serviceJobId,
                            jobStatus: status,
                            documentStatus: documentStatus || 'none',
                            jobVersion: currentVersion + 1,
                        });

                        // Track successful job status update
                        trackJobStatusUpdate({
                            jobId: serviceJobId,
                            status,
                            attempt: attempt + 1,
                            documentId: job.documentId || undefined,
                            documentStatus: documentStatus || undefined,
                        });

                        return finalJob;
                    });
                }
                catch (error) {
                    if (error instanceof OptimisticLockError) {
                        attempt++;

                        // Track optimistic lock conflict for monitoring
                        trackOptimisticLockConflict({
                            resource: 'job',
                            resourceId: serviceJobId,
                            attempt,
                            maxRetries,
                            operation: 'updateJobStatus',
                        });

                        // Log with increasing severity based on attempt count
                        if (attempt >= maxRetries - 1) {
                            logger.error(
                                'Optimistic lock conflict - final retry',
                                {
                                    serviceJobId,
                                    attempt,
                                    maxRetries,
                                    status,
                                },
                            );
                        }
                        else if (attempt >= 2) {
                            logger.warn(
                                'Optimistic lock conflict - multiple retries',
                                {
                                    serviceJobId,
                                    attempt,
                                    maxRetries,
                                    status,
                                },
                            );
                        }
                        else {
                            logger.info('Optimistic lock conflict - retrying', {
                                serviceJobId,
                                attempt,
                                maxRetries,
                                status,
                            });
                        }

                        // Exponential backoff
                        await new Promise((resolve) =>
                            setTimeout(resolve, Math.pow(2, attempt) * 100),
                        );

                        continue;
                    }

                    throw error;
                }
            }

            logger.error('Failed to update job after all retries', {
                serviceJobId,
                status,
                maxRetries,
            });

            // Track retry exhaustion
            trackRetryExhaustion({
                operation: 'updateJobStatus',
                resourceId: serviceJobId,
                maxRetries,
                error: 'Optimistic lock conflicts',
            });

            throw new Error(`Failed to update job after ${maxRetries} retries`);
        }
        catch (error) {
            logger.error('Error updating service job status', {
                error,
                serviceJobId,
                status,
            });
            throw error;
        }
    }

    /**
     * Bulk update job statuses with optimistic locking
     * Efficiently updates multiple jobs to the same status
     * Also updates related document statuses atomically
     */
    static async bulkUpdateJobStatuses(
        jobIds: string[],
        status: ServiceJobStatus,
    ) {
        try {
            const maxRetries = 5;
            let successfulUpdates = 0;
            let attempt = 0;

            while (attempt < maxRetries && successfulUpdates < jobIds.length) {
                // Get all jobs with version numbers and document relations
                const jobs = await prisma.serviceJob.findMany({
                    where: { id: { in: jobIds } },
                    select: {
                        id: true,
                        version: true,
                        documentId: true,
                        documentStatusPhase: true,
                    },
                });

                // Build update operations with version checks
                const updateOperations = jobs.map((job) => ({
                    jobId: job.id,
                    currentVersion: job.version,
                    documentId: job.documentId,
                    targetDocumentStatus: job.documentStatusPhase
                        ? getTargetDocumentStatus(
                            job.documentStatusPhase,
                            status,
                        )
                        : null,
                }));

                try {
                    await prisma.$transaction(async (tx) => {
                        const updateData: {
                            status: ServiceJobStatus;
                            resolved?: boolean;
                            version: { increment: number };
                        } = {
                            status,
                            version: { increment: 1 },
                        };

                        if (status === ServiceJobStatus.COMPLETED) {
                            updateData.resolved = true;
                        }

                        // Update each job with version check
                        for (const op of updateOperations) {
                            const result = await tx.serviceJob.updateMany({
                                where: {
                                    id: op.jobId,
                                    version: op.currentVersion,
                                },
                                data: updateData,
                            });

                            if (result.count === 0) {
                                throw new OptimisticLockError(
                                    `Version conflict for job ${op.jobId}`,
                                );
                            }

                            successfulUpdates++;
                        }

                        // Group documents by target status
                        const docStatusGroups = new Map<
                            DocumentStatus,
                            string[]
                        >();

                        for (const op of updateOperations) {
                            if (op.documentId && op.targetDocumentStatus) {
                                const existing =
                                    docStatusGroups.get(
                                        op.targetDocumentStatus,
                                    ) || [];
                                existing.push(op.documentId);
                                docStatusGroups.set(
                                    op.targetDocumentStatus,
                                    existing,
                                );
                            }
                        }

                        // Update documents in bulk by status
                        for (const [
                            targetStatus,
                            docIds,
                        ] of docStatusGroups.entries()) {
                            await tx.document.updateMany({
                                where: {
                                    id: { in: docIds },
                                },
                                data: {
                                    status: targetStatus,
                                    updatedAt: new Date(),
                                },
                            });
                        }

                        logger.info('Bulk update succeeded', {
                            jobIds,
                            status,
                            jobCount: jobs.length,
                            documentGroups: Array.from(
                                docStatusGroups.entries(),
                            ).map(([status, docIds]) => ({
                                status,
                                count: docIds.length,
                            })),
                        });
                    });

                    // Success - exit retry loop
                    break;
                }
                catch (error) {
                    if (error instanceof OptimisticLockError) {
                        attempt++;

                        // Log with increasing severity
                        if (attempt >= maxRetries - 1) {
                            logger.error(
                                'Bulk update version conflict - final retry',
                                {
                                    attempt,
                                    maxRetries,
                                    jobCount: jobIds.length,
                                    status,
                                },
                            );
                        }
                        else if (attempt >= 2) {
                            logger.warn(
                                'Bulk update version conflict - multiple retries',
                                {
                                    attempt,
                                    maxRetries,
                                    jobCount: jobIds.length,
                                    status,
                                },
                            );
                        }
                        else {
                            logger.info(
                                'Bulk update version conflict - retrying',
                                {
                                    attempt,
                                    maxRetries,
                                    jobCount: jobIds.length,
                                    status,
                                },
                            );
                        }

                        // Exponential backoff
                        await new Promise((resolve) =>
                            setTimeout(resolve, Math.pow(2, attempt) * 100),
                        );

                        // Reset counter for next attempt
                        successfulUpdates = 0;
                        continue;
                    }

                    throw error;
                }
            }

            if (successfulUpdates < jobIds.length) {
                logger.error('Failed to update all jobs after all retries', {
                    maxRetries,
                    successfulUpdates,
                    totalJobs: jobIds.length,
                    status,
                });
                throw new Error(
                    `Failed to update all jobs after ${maxRetries} retries. ` +
                        `Updated ${successfulUpdates}/${jobIds.length}`,
                );
            }

            return { count: successfulUpdates };
        }
        catch (error) {
            logger.error('Error bulk updating service job statuses', {
                error,
                jobIds,
                status,
            });
            throw error;
        }
    }

    /**
     * Check if there's an active (PENDING or IN_PROGRESS) job for a document
     * Used by orchestrator service to prevent duplicate job creation
     * @deprecated Use hasActiveJobForDocumentPhase for phase-specific checks
     */
    static async hasActiveJobForDocument(documentId: string): Promise<boolean> {
        try {
            const activeJob = await prisma.serviceJob.findFirst({
                where: {
                    documentId,
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                },
                select: {
                    id: true,
                    status: true,
                },
            });

            const hasActiveJob = activeJob !== null;

            logger.debug('Checked for active job for document', {
                documentId,
                hasActiveJob,
                jobId: activeJob?.id,
                status: activeJob?.status,
            });

            return hasActiveJob;
        }
        catch (error) {
            logger.error('Error checking for active job for document', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Check if there's an active job for a document in a specific phase.
     * For CHILD jobs (document processing) - check by documentId + phase.
     * This allows an UPLOADING phase job to not block a PROCESSING phase job.
     */
    static async hasActiveJobForDocumentPhase(
        documentId: string,
        phase: DocumentStatusPhase,
    ): Promise<boolean> {
        try {
            const activeJob = await prisma.serviceJob.findFirst({
                where: {
                    documentId,
                    documentStatusPhase: phase,
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                },
                select: {
                    id: true,
                    status: true,
                    documentStatusPhase: true,
                },
            });

            const hasActiveJob = activeJob !== null;

            logger.debug('Checked for active job for document phase', {
                documentId,
                phase,
                hasActiveJob,
                jobId: activeJob?.id,
                status: activeJob?.status,
            });

            return hasActiveJob;
        }
        catch (error) {
            logger.error('Error checking for active job for document phase', {
                error,
                documentId,
                phase,
            });
            throw error;
        }
    }

    /**
     * Check if there's an active parent job for a given source type.
     * For PARENT jobs - check by organizationId + jobSourceType + optional source reference.
     * This prevents duplicate parent jobs (e.g., two SharePoint syncs for the same site).
     */
    static async hasActiveParentJob(
        organizationId: string,
        sourceType: JobSourceType,
        sourceId?: string, // e.g., sharepointSiteId for SHAREPOINT_SYNC
    ): Promise<boolean> {
        try {
            const activeJob = await prisma.serviceJob.findFirst({
                where: {
                    organizationId,
                    jobSourceType: sourceType,
                    parentTaskId: null, // Is a parent (no parent of its own)
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                    ...(sourceId && { sharepointSiteId: sourceId }),
                },
                select: {
                    id: true,
                    status: true,
                    jobSourceType: true,
                },
            });

            const hasActiveJob = activeJob !== null;

            logger.debug('Checked for active parent job', {
                organizationId,
                sourceType,
                sourceId,
                hasActiveJob,
                jobId: activeJob?.id,
                status: activeJob?.status,
            });

            return hasActiveJob;
        }
        catch (error) {
            logger.error('Error checking for active parent job', {
                error,
                organizationId,
                sourceType,
                sourceId,
            });
            throw error;
        }
    }

    /**
     * Get active jobs by source type for an organization.
     * Useful for displaying currently running operations in the UI.
     */
    static async getActiveJobsBySourceType(
        organizationId: string,
        sourceType?: JobSourceType,
    ) {
        try {
            const activeJobs = await prisma.serviceJob.findMany({
                where: {
                    organizationId,
                    parentTaskId: null, // Only parent jobs
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                    ...(sourceType && { jobSourceType: sourceType }),
                },
                include: {
                    childTasks: {
                        select: {
                            id: true,
                            status: true,
                            documentStatusPhase: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            logger.debug('Fetched active jobs by source type', {
                organizationId,
                sourceType,
                count: activeJobs.length,
            });

            return activeJobs;
        }
        catch (error) {
            logger.error('Error fetching active jobs by source type', {
                error,
                organizationId,
                sourceType,
            });
            throw error;
        }
    }
}
