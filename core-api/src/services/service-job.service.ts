import { ServiceJobStatus, DocumentStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export interface CreateServiceJobParams {
    taskName: string;
    description: string;
    triggeredBy: string; // User ID or system identifier
    organizationId: string;
    parentTaskId?: string;
    documentId?: string;
    sharepointSiteId?: string; // Optional - for parent tasks
}

export interface CreateServiceJobResult {
    job: any; // The service job with includes
    wasExisting: boolean; // True if returned existing job, false if created new
}

export interface UpdateServiceJobParams {
    resolved?: boolean;
    status?: ServiceJobStatus;
}

export class ServiceJobService {
    /**
     * Create a new service job (parent or child) with idempotent behavior.
     * If a PENDING or IN_PROGRESS job already exists for the same document and task type,
     * returns the existing job instead of creating a duplicate.
     * This prevents duplicate processing by worker services.
     */
    static async createServiceJob(
        params: CreateServiceJobParams,
    ): Promise<CreateServiceJobResult> {
        try {
            let wasExisting = false;

            // Use transaction to ensure atomicity
            const serviceJob = await prisma.$transaction(async (tx) => {
                // If this is a document-related job, check for existing active jobs
                if (params.documentId) {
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
                            'Idempotent job creation - returning existing job',
                            {
                                existingJobId: existingJob.id,
                                documentId: params.documentId,
                                taskName: params.taskName,
                                status: existingJob.status,
                            },
                        );
                        wasExisting = true;
                        return existingJob;
                    }
                }

                // No existing job found - create new one
                // Mark document as PROCESSING when creating first job
                if (params.documentId) {
                    await tx.document.update({
                        where: { id: params.documentId },
                        data: { status: DocumentStatus.PROCESSING },
                    });
                }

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

                logger.info('Created service job', {
                    serviceJobId: newJob.id,
                    taskName: newJob.taskName,
                    organizationId: params.organizationId,
                    parentTaskId: params.parentTaskId,
                    documentStatus: params.documentId
                        ? DocumentStatus.PROCESSING
                        : null,
                });

                return newJob;
            });

            return {
                job: serviceJob,
                wasExisting,
            };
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
     * Finds the parent job associated with a document through the SharePoint site relationship
     */
    static async getParentJobByDocumentId(documentId: string) {
        try {
            // First, get the document with its SharePoint site
            const document = await prisma.document.findUnique({
                where: { id: documentId },
                select: {
                    id: true,
                    sharepointSiteId: true,
                },
            });

            if (!document || !document.sharepointSiteId) {
                logger.info(
                    'No document found or document has no SharePoint site',
                    { documentId },
                );
                return null;
            }

            // Then find the parent job for that SharePoint site
            const parentJob = await this.getParentJobBySharePointSiteId(
                document.sharepointSiteId,
            );

            if (parentJob) {
                logger.info('Found parent job by document ID', {
                    documentId,
                    serviceJobId: parentJob.id,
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
     * Update job status by ID
     * Simpler method specifically for status updates
     * Also updates related document status
     */
    static async updateJobStatus(
        serviceJobId: string,
        status: ServiceJobStatus,
    ) {
        try {
            // Get job with document relation
            const job = await prisma.serviceJob.findUnique({
                where: { id: serviceJobId },
                include: { document: true },
            });

            if (!job) {
                throw new Error(`ServiceJob ${serviceJobId} not found`);
            }

            // Map ServiceJob status to DocumentStatus
            const documentStatusMap: Record<
                ServiceJobStatus,
                DocumentStatus | null
            > = {
                PENDING: null, // Don't update (could be UPLOADED already)
                IN_PROGRESS: DocumentStatus.PROCESSING,
                COMPLETED: DocumentStatus.READY,
                FAILED: DocumentStatus.FAILED,
            };

            const documentStatus = documentStatusMap[status];

            // Use transaction to update both job and document atomically
            return prisma.$transaction(async (tx) => {
                // Automatically set resolved=true when status is COMPLETED
                const updateData: {
                    status: ServiceJobStatus;
                    resolved?: boolean;
                } = { status };
                if (status === ServiceJobStatus.COMPLETED) {
                    updateData.resolved = true;
                }

                // Update the job status
                const updatedJob = await tx.serviceJob.update({
                    where: { id: serviceJobId },
                    data: updateData,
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
                    },
                });

                // Update document status if job is related to a document
                if (job.documentId && documentStatus) {
                    await tx.document.update({
                        where: { id: job.documentId },
                        data: { status: documentStatus },
                    });

                    logger.info('Updated document status via job', {
                        documentId: job.documentId,
                        documentStatus,
                    });
                }

                logger.info('Updated service job status', {
                    serviceJobId,
                    status,
                    documentStatus: documentStatus || 'none',
                });

                return updatedJob;
            });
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
     * Bulk update job statuses
     * Efficiently updates multiple jobs to the same status
     * Also updates related document statuses
     */
    static async bulkUpdateJobStatuses(
        jobIds: string[],
        status: ServiceJobStatus,
    ) {
        try {
            // Get all jobs with document relations
            const jobs = await prisma.serviceJob.findMany({
                where: { id: { in: jobIds } },
                select: { id: true, documentId: true },
            });

            // Map ServiceJob status to DocumentStatus
            const documentStatusMap: Record<
                ServiceJobStatus,
                DocumentStatus | null
            > = {
                PENDING: null,
                IN_PROGRESS: DocumentStatus.PROCESSING,
                COMPLETED: DocumentStatus.READY,
                FAILED: DocumentStatus.FAILED,
            };

            const documentStatus = documentStatusMap[status];

            // Use transaction for atomicity
            await prisma.$transaction(async (tx) => {
                // Automatically set resolved=true when status is COMPLETED
                const updateData: {
                    status: ServiceJobStatus;
                    resolved?: boolean;
                } = { status };
                if (status === ServiceJobStatus.COMPLETED) {
                    updateData.resolved = true;
                }

                // Update all jobs
                await tx.serviceJob.updateMany({
                    where: { id: { in: jobIds } },
                    data: updateData,
                });

                // Update related documents
                if (documentStatus) {
                    const documentIds = jobs
                        .map((j) => j.documentId)
                        .filter((id): id is string => id !== null);

                    if (documentIds.length > 0) {
                        await tx.document.updateMany({
                            where: { id: { in: documentIds } },
                            data: { status: documentStatus },
                        });

                        logger.info('Bulk updated document statuses via jobs', {
                            documentCount: documentIds.length,
                            documentStatus,
                        });
                    }
                }
            });

            logger.info('Bulk updated service job statuses', {
                jobIds,
                status,
                updatedCount: jobs.length,
                documentStatus: documentStatus || 'none',
            });

            return { count: jobs.length };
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
}
