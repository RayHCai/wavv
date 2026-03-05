import {
    ServiceJobStatus,
    DocumentStatus,
    DocumentStatusPhase,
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
    PROCESSING: [DocumentStatus.EMBEDDING, DocumentStatus.FAILED],
    EMBEDDING: [DocumentStatus.READY, DocumentStatus.FAILED],
    READY: [DocumentStatus.PROCESSING, DocumentStatus.EMBEDDING], // Allow re-processing and re-embedding
    FAILED: [DocumentStatus.PROCESSING, DocumentStatus.EMBEDDING], // Allow retry from failed state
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
        // COMPLETED intentionally omitted: the PROCESSING child job's
        // IN_PROGRESS handles the UPLOADING → PROCESSING transition.
        // This prevents a race where marking the upload job COMPLETED
        // advances the doc to PROCESSING before the S3 event handler
        // can create the processing child job.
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
    jobName: string;
    description: string;
    triggeredBy: string; // User ID or system identifier
    organizationId: string;
    parentJobId?: string;
    documentId?: string;
    sharepointSiteId?: string; // Optional - for parent jobs
    documentStatusPhase?: DocumentStatusPhase; // Document status phase this job manages
}

export interface CreateServiceJobResult {
    job: any; // The service job with includes
    wasExisting: boolean; // True if returned existing job, false if created new
}

export interface UpdateServiceJobParams {
    status?: ServiceJobStatus;
    documentId?: string;
    failureReason?: string;
    failureMessage?: string;
    failureDetails?: Record<string, unknown>;
    failedAt?: Date;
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
                        // Create a deterministic lock key from documentId + phase/jobName
                        const lockKey = params.documentStatusPhase
                            ? `${params.documentId}:${params.documentStatusPhase}`
                            : `${params.documentId}:${params.jobName}`;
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
                                jobName: params.jobName,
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
                                parentJob: {
                                    select: {
                                        id: true,
                                        jobName: true,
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
                                    jobName: params.jobName,
                                    status: existingJob.status,
                                    documentStatusPhase:
                                        params.documentStatusPhase,
                                },
                            );

                            // Track duplicate job attempt (idempotency working)
                            trackJobCreation({
                                jobId: existingJob.id,
                                jobName: params.jobName,
                                documentId: params.documentId,
                                wasExisting: true,
                                phase: params.documentStatusPhase || undefined,
                            });

                            return {
                                job: existingJob,
                                wasExisting: true,
                            };
                        }

                        // Also block on recently completed jobs for the same
                        // phase. A fast job can finish before the next S3
                        // re-delivery, leaving no active job to catch —
                        // returning wasExisting prevents a duplicate dispatch.
                        if (params.documentStatusPhase) {
                            const recentThreshold = new Date(
                                Date.now() - 30 * 60 * 1000,
                            ); // 30 min window

                            const recentCompletedJob =
                                await tx.serviceJob.findFirst({
                                    where: {
                                        documentId: params.documentId,
                                        documentStatusPhase:
                                            params.documentStatusPhase,
                                        status: ServiceJobStatus.COMPLETED,
                                        updatedAt: {
                                            gte: recentThreshold,
                                        },
                                    },
                                    orderBy: { updatedAt: 'desc' },
                                    select: { id: true, status: true },
                                });

                            if (recentCompletedJob) {
                                logger.info(
                                    'Recently completed job found - returning to prevent duplicate',
                                    {
                                        existingJobId: recentCompletedJob.id,
                                        documentId: params.documentId,
                                        documentStatusPhase:
                                            params.documentStatusPhase,
                                    },
                                );

                                trackJobCreation({
                                    jobId: recentCompletedJob.id,
                                    jobName: params.jobName,
                                    documentId: params.documentId,
                                    wasExisting: true,
                                    phase:
                                        params.documentStatusPhase || undefined,
                                });

                                return {
                                    job: recentCompletedJob,
                                    wasExisting: true,
                                };
                            }
                        }
                    }

                    // No existing active or recently completed job — create new one
                    const newJob = await tx.serviceJob.create({
                        data: {
                            jobName: params.jobName,
                            description: params.description,
                            triggeredBy: params.triggeredBy,
                            organizationId: params.organizationId,
                            ...(params.parentJobId && {
                                parentJobId: params.parentJobId,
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
                            parentJob: {
                                select: {
                                    id: true,
                                    jobName: true,
                                },
                            },
                        },
                    });

                    logger.info('Created new service job', {
                        serviceJobId: newJob.id,
                        jobName: newJob.jobName,
                        organizationId: params.organizationId,
                        parentJobId: params.parentJobId,
                        documentId: params.documentId,
                        documentStatusPhase: params.documentStatusPhase,
                    });

                    // Track job creation
                    trackJobCreation({
                        jobId: newJob.id,
                        jobName: newJob.jobName,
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
                    parentJob: {
                        select: {
                            id: true,
                            jobName: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteName: true,
                            webUrl: true,
                        },
                    },
                    childJobs: {
                        select: {
                            id: true,
                            jobName: true,
                            status: true,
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
                    parentJobId: null,
                },
                include: {
                    organization: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    childJobs: {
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
                const computedStatus = this.computeParentStatus(job.childJobs);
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
            const serviceJob = await prisma.serviceJob.update({
                where: { id: serviceJobId },
                data: {
                    ...(params.status && {
                        status: params.status,
                    }),
                    ...(params.documentId && {
                        document: { connect: { id: params.documentId } },
                    }),
                    ...(params.failureReason && {
                        failureReason: params.failureReason,
                    }),
                    ...(params.failureMessage && {
                        failureMessage: params.failureMessage,
                    }),
                    ...(params.failureDetails && {
                        failureDetails: params.failureDetails as any,
                    }),
                    ...(params.failedAt && {
                        failedAt: params.failedAt,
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
                    parentJob: {
                        select: {
                            id: true,
                            jobName: true,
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
     * Sync a parent job's status based on its children's statuses.
     * Called after a child job status is updated to keep the parent in sync.
     * Non-critical: failures are logged but do not propagate.
     */
    private static async syncParentJobStatus(
        parentJobId: string,
    ): Promise<void> {
        try {
            // Fetch all children of the parent
            const children = await prisma.serviceJob.findMany({
                where: { parentJobId: parentJobId },
                select: { status: true },
            });

            const computedStatus = this.computeParentStatus(children);

            // Fetch current parent to check if update is needed
            const parent = await prisma.serviceJob.findUnique({
                where: { id: parentJobId },
                select: { status: true, version: true },
            });

            if (!parent || parent.status === computedStatus) {
                return; // No update needed
            }

            const updateData: {
                status: ServiceJobStatus;
                version: { increment: number };
            } = {
                status: computedStatus,
                version: { increment: 1 },
            };

            await prisma.serviceJob.updateMany({
                where: {
                    id: parentJobId,
                    version: parent.version,
                },
                data: updateData,
            });

            logger.info('Parent job status synced from children', {
                parentJobId,
                computedStatus,
                previousStatus: parent.status,
                childCount: children.length,
            });
        }
        catch (error) {
            // Non-critical: log but don't propagate
            logger.error('Failed to sync parent job status', {
                error,
                parentJobId,
            });
        }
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
     * Get all jobs for a document
     * Returns all service jobs (parent and child) associated with a document ID
     */
    static async getJobsByDocumentId(documentId: string) {
        try {
            const jobInclude = {
                organization: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
                parentJob: {
                    select: {
                        id: true,
                        jobName: true,
                    },
                },
                childJobs: {
                    select: {
                        id: true,
                        jobName: true,
                        status: true,
                        createdAt: true,
                    },
                    orderBy: {
                        createdAt: 'asc' as const,
                    },
                },
            };

            // First, try to get parent jobs with their children
            const parentJobs = await prisma.serviceJob.findMany({
                where: {
                    documentId,
                    parentJobId: null,
                },
                include: jobInclude,
                orderBy: {
                    createdAt: 'asc',
                },
            });

            // If no parent jobs found, fall back to child jobs for this document
            if (parentJobs.length === 0) {
                const childJobs = await prisma.serviceJob.findMany({
                    where: {
                        documentId,
                        parentJobId: { not: null },
                    },
                    include: jobInclude,
                    orderBy: {
                        createdAt: 'asc',
                    },
                });

                logger.info(
                    'Fetched child jobs by document ID (no parent jobs found)',
                    {
                        documentId,
                        jobCount: childJobs.length,
                    },
                );

                return childJobs;
            }

            logger.info('Fetched parent jobs by document ID', {
                documentId,
                jobCount: parentJobs.length,
            });

            return parentJobs;
        }
        catch (error) {
            logger.error('Error fetching jobs by document ID', {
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
                    parentJobId: null,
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
                    childJobs: {
                        select: {
                            id: true,
                            jobName: true,
                            status: true,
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
     * Get parent job by document ID.
     * Prefers a root parent (parentJobId: null) for re-process/re-embed flows.
     * Falls back to the oldest job for the document (e.g. the SharePoint upload
     * job created by create-with-job, which has a non-null parentJobId).
     */
    static async getParentJobByDocumentId(documentId: string) {
        const jobInclude = {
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
            childJobs: {
                select: {
                    id: true,
                    jobName: true,
                    status: true,
                },
                orderBy: {
                    createdAt: 'desc' as const,
                },
            },
        };

        try {
            // 1. Prefer a root parent job (parentJobId: null).
            //    Re-process / re-embed flows create new root parents, so the
            //    most recent one is the currently-active operation.
            let parentJob = await prisma.serviceJob.findFirst({
                where: {
                    documentId,
                    parentJobId: null,
                },
                include: jobInclude,
                orderBy: {
                    createdAt: 'desc',
                },
            });

            // 2. Fallback: for SharePoint uploads the first job is created by
            //    create-with-job with a non-null parentJobId (linked to the
            //    sync parent). Return the oldest job for the document so
            //    processing / embedding child jobs can be attached to it.
            if (!parentJob) {
                parentJob = await prisma.serviceJob.findFirst({
                    where: {
                        documentId,
                    },
                    include: jobInclude,
                    orderBy: {
                        createdAt: 'asc',
                    },
                });
            }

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
        failureInfo?: {
            failureReason?: string;
            failureMessage?: string;
            failureDetails?: Record<string, unknown>;
            failedAt?: Date;
        },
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
                    const updatedJob = await prisma.$transaction(async (tx) => {
                        // Update job with version check
                        const updateData: Record<string, any> = {
                            status,
                            version: { increment: 1 },
                        };

                        // Include failure tracking fields when job fails
                        if (status === ServiceJobStatus.FAILED && failureInfo) {
                            if (failureInfo.failureReason)
                                updateData.failureReason =
                                    failureInfo.failureReason;
                            if (failureInfo.failureMessage)
                                updateData.failureMessage =
                                    failureInfo.failureMessage;
                            if (failureInfo.failureDetails)
                                updateData.failureDetails =
                                    failureInfo.failureDetails;
                            updateData.failedAt =
                                failureInfo.failedAt ?? new Date();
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

                    // After child job transaction succeeds, sync parent job status
                    if (job.parentJobId) {
                        await this.syncParentJobStatus(job.parentJobId);
                    }

                    return updatedJob;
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
                            version: { increment: number };
                        } = {
                            status,
                            version: { increment: 1 },
                        };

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
     * Stale job threshold in milliseconds.
     * Jobs IN_PROGRESS for longer than this (without a heartbeat) are considered
     * stuck and will be automatically failed. Default: 2 hours.
     *
     * Embed batch tasks send heartbeats (touching updatedAt) after each batch
     * completes, so a legitimately progressing job will always have a recent
     * updatedAt. Only truly stuck jobs (e.g., lost Celery chord callbacks when
     * Redis drops chord state) will have a stale updatedAt.
     */
    private static readonly STALE_JOB_THRESHOLD_MS = 2 * 60 * 60 * 1000;

    /**
     * Lightweight heartbeat: touch a job's updatedAt without changing status.
     * Used by embedding batch tasks to signal progress, preventing the stale
     * job detector from incorrectly failing legitimately running jobs.
     */
    static async touchJobUpdatedAt(serviceJobId: string): Promise<void> {
        try {
            await prisma.serviceJob.update({
                where: { id: serviceJobId },
                data: { updatedAt: new Date() },
            });
            logger.debug('Job heartbeat updated', { serviceJobId });
        }
        catch (error) {
            // Non-critical: log but don't propagate
            logger.warn('Failed to update job heartbeat', {
                error,
                serviceJobId,
            });
        }
    }

    /**
     * Check if there's an active job for a document in a specific phase.
     * For CHILD jobs (document processing) - check by documentId + phase.
     * This allows an UPLOADING phase job to not block a PROCESSING phase job.
     *
     * Jobs whose updatedAt is older than STALE_JOB_THRESHOLD_MS (2h) are
     * automatically marked as FAILED and excluded from the active check.
     * Embed batch tasks send heartbeats to keep updatedAt fresh, so only
     * truly stuck jobs will exceed this threshold.
     */
    static async hasActiveJobForDocumentPhase(
        documentId: string,
        phase: DocumentStatusPhase,
    ): Promise<boolean> {
        try {
            // First, detect and fail any stale jobs for this document/phase
            await this.failStaleJobsForPhase(documentId, phase);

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

            let hasActiveJob = activeJob !== null;

            // If no active job exists, also check whether the document has
            // already advanced past this phase. A fast job can complete
            // before the next SQS re-delivery arrives, leaving no
            // PENDING/IN_PROGRESS job to block duplicates — the document
            // status is the authoritative record in that case.
            //
            // Only the statuses that indicate the phase is *done* are listed
            // here (i.e. the document moved to the next phase or finished).
            // In-flight statuses (PROCESSING for the PROCESSING phase,
            // EMBEDDING for the EMBEDDING phase) are intentionally excluded:
            // - If a job is actually running, the active-job query above
            //   already catches it.
            // - Including in-flight statuses would incorrectly block the
            //   *first* S3 event when it arrives after the previous phase's
            //   job marked itself COMPLETED (e.g. doc = EMBEDDING before any
            //   EMBEDDING job has been created), causing embeddings to be
            //   silently skipped.
            if (!hasActiveJob) {
                const phasesAlreadyPassed: Partial<
                    Record<DocumentStatusPhase, DocumentStatus[]>
                > = {
                    [DocumentStatusPhase.PROCESSING]: [
                        DocumentStatus.EMBEDDING,
                        DocumentStatus.READY,
                    ],
                    [DocumentStatusPhase.EMBEDDING]: [DocumentStatus.READY],
                };

                const thresholds = phasesAlreadyPassed[phase];
                if (thresholds) {
                    const doc = await prisma.document.findUnique({
                        where: { id: documentId },
                        select: { status: true },
                    });

                    if (doc && thresholds.includes(doc.status)) {
                        logger.info(
                            'Document already past phase, blocking new job',
                            {
                                documentId,
                                phase,
                                documentStatus: doc.status,
                            },
                        );
                        hasActiveJob = true;
                    }
                }
            }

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
     * Find and fail stale PENDING or IN_PROGRESS jobs for a document in a
     * specific phase. A job is considered stale if its updatedAt is older than
     * STALE_JOB_THRESHOLD_MS (default: 2 hours).
     *
     * Covers two failure modes:
     * 1. PENDING jobs whose orchestrator worker-HTTP call failed — the job was
     *    created but never submitted to Celery. These will remain PENDING
     *    forever unless cleaned up here.
     * 2. IN_PROGRESS jobs whose Celery chord callback was lost (e.g. Redis
     *    restart dropped chord state). Embed batch heartbeats keep updatedAt
     *    fresh for legitimately running jobs, so only truly stuck jobs exceed
     *    the threshold.
     */
    private static async failStaleJobsForPhase(
        documentId: string,
        phase: DocumentStatusPhase,
    ): Promise<void> {
        try {
            const staleThreshold = new Date(
                Date.now() - this.STALE_JOB_THRESHOLD_MS,
            );

            const staleJobs = await prisma.serviceJob.findMany({
                where: {
                    documentId,
                    documentStatusPhase: phase,
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                    updatedAt: {
                        lt: staleThreshold,
                    },
                },
                select: {
                    id: true,
                    status: true,
                    updatedAt: true,
                },
            });

            if (staleJobs.length === 0) {
                return;
            }

            logger.warn(
                'Detected stale PENDING/IN_PROGRESS jobs - marking as FAILED',
                {
                    documentId,
                    phase,
                    staleJobCount: staleJobs.length,
                    staleJobIds: staleJobs.map((j) => j.id),
                    staleJobStatuses: staleJobs.map((j) => j.status),
                    thresholdMs: this.STALE_JOB_THRESHOLD_MS,
                },
            );

            // Fail each stale job
            for (const staleJob of staleJobs) {
                try {
                    await this.updateJobStatus(
                        staleJob.id,
                        ServiceJobStatus.FAILED,
                    );
                    logger.info('Stale job marked as FAILED', {
                        jobId: staleJob.id,
                        documentId,
                        phase,
                        lastUpdatedAt: staleJob.updatedAt,
                    });
                }
                catch (error) {
                    logger.error('Failed to mark stale job as FAILED', {
                        error,
                        jobId: staleJob.id,
                        documentId,
                        phase,
                    });
                }
            }
        }
        catch (error) {
            // Non-critical: log and continue - don't block the active job check
            logger.error('Error checking for stale jobs', {
                error,
                documentId,
                phase,
            });
        }
    }

    /**
     * Get active parent jobs for an organization.
     * Useful for displaying currently running operations in the UI.
     *
     * Computes real parent status from children and filters out jobs
     * that are actually completed or failed (safety net for any parent
     * jobs whose stored status hasn't been synced yet).
     */
    static async getActiveJobs(organizationId: string) {
        try {
            const candidateJobs = await prisma.serviceJob.findMany({
                where: {
                    organizationId,
                    parentJobId: null, // Only parent jobs
                    status: {
                        in: [
                            ServiceJobStatus.PENDING,
                            ServiceJobStatus.IN_PROGRESS,
                        ],
                    },
                },
                include: {
                    childJobs: {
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

            // Filter out parent jobs whose children indicate they're actually done
            const activeJobs = candidateJobs.filter((job) => {
                if (job.childJobs.length === 0) {
                    return true; // No children yet, still active
                }
                const computedStatus = this.computeParentStatus(job.childJobs);
                return (
                    computedStatus !== ServiceJobStatus.COMPLETED &&
                    computedStatus !== ServiceJobStatus.FAILED
                );
            });

            logger.debug('Fetched active jobs', {
                organizationId,
                candidateCount: candidateJobs.length,
                activeCount: activeJobs.length,
            });

            return activeJobs;
        }
        catch (error) {
            logger.error('Error fetching active jobs', {
                error,
                organizationId,
            });
            throw error;
        }
    }
}
