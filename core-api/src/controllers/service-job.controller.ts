import { Response } from 'express';

import { ServiceJobService } from '@/services/service-job.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { ServiceJobStatus, DocumentStatusPhase } from '@prisma/client';

export class ServiceJobController {
    /**
     * Create a new service job (parent or child)
     * POST /api/v1/jobs
     * Requires: Service authentication
     */
    static async createServiceJob(req: ServiceAuthRequest, res: Response) {
        try {
            const {
                jobName,
                description,
                triggeredBy,
                organizationId,
                parentId,
                documentId,
                sharepointSiteId,
                documentStatusPhase,
            } = req.body;

            // Validate required fields
            if (!jobName || !description || !triggeredBy || !organizationId) {
                return ResponseUtil.error(
                    res,
                    'Missing required fields: jobName, description, triggeredBy, organizationId',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // If parentId is provided, verify it exists
            if (parentId) {
                const parentJob =
                    await ServiceJobService.getServiceJobById(parentId);
                if (!parentJob) {
                    return ResponseUtil.error(
                        res,
                        'Parent job not found',
                        404,
                        'PARENT_JOB_NOT_FOUND',
                    );
                }

                // Verify parent belongs to the same organization
                if (parentJob.organizationId !== organizationId) {
                    return ResponseUtil.error(
                        res,
                        'Parent job does not belong to the specified organization',
                        400,
                        'VALIDATION_ERROR',
                    );
                }
            }

            const result = await ServiceJobService.createServiceJob({
                jobName,
                description,
                triggeredBy,
                organizationId,
                parentJobId: parentId,
                documentId,
                sharepointSiteId,
                documentStatusPhase,
            });

            // Return 200 if existing job, 201 if newly created
            const statusCode = result.wasExisting ? 200 : 201;

            return ResponseUtil.success(
                res,
                {
                    ...result.job,
                    wasExisting: result.wasExisting,
                },
                statusCode,
            );
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to create service job: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
    /**
     * Get all jobs for an organization (nested with parents first and then a sub-list of children)
     * GET /api/v1/organizations/:organizationId/jobs
     * Requires: ORG_EDIT permission
     */
    static async getJobsByOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { organizationId } = req.params;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Get the user's database ID from their Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            // Verify user belongs to the organization
            if (user.organizationId !== organizationId) {
                return ResponseUtil.error(
                    res,
                    'User does not belong to this organization',
                    403,
                    'FORBIDDEN',
                );
            }

            const jobs =
                await ServiceJobService.getJobsByOrganization(organizationId);

            return ResponseUtil.success(res, jobs);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get jobs: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get a service job by ID
     * GET /api/v1/jobs/:id
     */
    static async getServiceJobById(req: ServiceAuthRequest, res: Response) {
        try {
            if (!req.clerkUserId) {
                return ResponseUtil.error(
                    res,
                    'User not authenticated',
                    401,
                    'UNAUTHORIZED',
                );
            }

            const { id } = req.params;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Job ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const serviceJob = await ServiceJobService.getServiceJobById(id);

            if (!serviceJob) {
                return ResponseUtil.error(
                    res,
                    'Job not found',
                    404,
                    'JOB_NOT_FOUND',
                );
            }

            // Get the user's database ID from their Clerk ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'USER_NOT_FOUND',
                );
            }

            // Verify user belongs to the organization
            if (user.organizationId !== serviceJob.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User does not have access to this job',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, serviceJob);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get job: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get all jobs for a document
     * GET /api/v1/jobs/by-document/:documentId
     * Requires: Service authentication
     */
    static async getJobsByDocument(req: ServiceAuthRequest, res: Response) {
        try {
            const { documentId } = req.params;

            if (!documentId) {
                return ResponseUtil.error(
                    res,
                    'Document ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const jobs =
                await ServiceJobService.getJobsByDocumentId(documentId);

            return ResponseUtil.success(res, jobs);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get jobs by document: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get parent job by SharePoint site ID
     * GET /api/v1/jobs/parent/sharepoint/:sharepointSiteId
     * Requires: Service authentication
     */
    static async getParentJobBySharePointSite(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            const { sharepointSiteId } = req.params;

            if (!sharepointSiteId) {
                return ResponseUtil.error(
                    res,
                    'SharePoint site ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const parentJob =
                await ServiceJobService.getParentJobBySharePointSiteId(
                    sharepointSiteId,
                );

            if (!parentJob) {
                return ResponseUtil.error(
                    res,
                    'Parent job not found for SharePoint site',
                    404,
                    'PARENT_JOB_NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, parentJob);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get parent job by SharePoint site: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get parent job by document ID
     * GET /api/v1/jobs/parent/document/:documentId
     * Requires: Service authentication
     */
    static async getParentJobByDocument(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            const { documentId } = req.params;

            if (!documentId) {
                return ResponseUtil.error(
                    res,
                    'Document ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const parentJob =
                await ServiceJobService.getParentJobByDocumentId(documentId);

            if (!parentJob) {
                return ResponseUtil.error(
                    res,
                    'Parent job not found for document',
                    404,
                    'PARENT_JOB_NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, parentJob);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get parent job by document: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Update job status
     * PATCH /api/v1/jobs/:id/status
     * Requires: Service authentication
     */
    static async updateJobStatus(req: ServiceAuthRequest, res: Response) {
        try {
            const { id } = req.params;
            const { status, failureReason, failureMessage, failureDetails } =
                req.body;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Job ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!status) {
                return ResponseUtil.error(
                    res,
                    'Status is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Validate status is a valid ServiceJobStatus enum value
            if (!Object.values(ServiceJobStatus).includes(status)) {
                return ResponseUtil.error(
                    res,
                    `Invalid status. Must be one of: ${Object.values(ServiceJobStatus).join(', ')}`,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Build failure info when status is FAILED
            const failureInfo =
                status === ServiceJobStatus.FAILED &&
                (failureReason || failureMessage || failureDetails)
                    ? {
                        failureReason,
                        failureMessage,
                        failureDetails,
                        failedAt: new Date(),
                    }
                    : undefined;

            const serviceJob = await ServiceJobService.updateJobStatus(
                id,
                status as ServiceJobStatus,
                failureInfo,
            );

            return ResponseUtil.success(res, serviceJob);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to update job status: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Bulk update job statuses
     * PATCH /api/v1/jobs/bulk-status
     * Requires: Service authentication
     */
    static async bulkUpdateJobStatuses(req: ServiceAuthRequest, res: Response) {
        try {
            const { jobIds, status } = req.body;

            if (!jobIds || !Array.isArray(jobIds) || jobIds.length === 0) {
                return ResponseUtil.error(
                    res,
                    'Job IDs array is required and must not be empty',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!status) {
                return ResponseUtil.error(
                    res,
                    'Status is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Validate status is a valid ServiceJobStatus enum value
            if (!Object.values(ServiceJobStatus).includes(status)) {
                return ResponseUtil.error(
                    res,
                    `Invalid status. Must be one of: ${Object.values(ServiceJobStatus).join(', ')}`,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const result = await ServiceJobService.bulkUpdateJobStatuses(
                jobIds,
                status as ServiceJobStatus,
            );

            return ResponseUtil.success(res, {
                updatedCount: result.count,
                jobIds,
                status,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to bulk update job statuses: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Check if there's an active job for a document in a specific phase
     * GET /api/v1/jobs/by-document/:documentId/has-active-phase/:phase
     * Requires: Service authentication
     */
    static async checkActiveJobForDocumentPhase(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        try {
            const { documentId, phase } = req.params;

            if (!documentId) {
                return ResponseUtil.error(
                    res,
                    'Document ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!phase) {
                return ResponseUtil.error(
                    res,
                    'Phase is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Validate phase is a valid DocumentStatusPhase enum value
            if (
                !Object.values(DocumentStatusPhase).includes(
                    phase as DocumentStatusPhase,
                )
            ) {
                return ResponseUtil.error(
                    res,
                    `Invalid phase. Must be one of: ${Object.values(DocumentStatusPhase).join(', ')}`,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const hasActiveJob =
                await ServiceJobService.hasActiveJobForDocumentPhase(
                    documentId,
                    phase as DocumentStatusPhase,
                );

            return ResponseUtil.success(res, { hasActiveJob, phase });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to check for active job phase: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Heartbeat: touch a job's updatedAt to signal progress
     * PATCH /api/v1/jobs/:id/heartbeat
     * Requires: Service authentication
     */
    static async heartbeatJob(req: ServiceAuthRequest, res: Response) {
        try {
            const { id } = req.params;

            if (!id) {
                return ResponseUtil.error(
                    res,
                    'Job ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            await ServiceJobService.touchJobUpdatedAt(id);

            return ResponseUtil.success(res, { acknowledged: true });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to heartbeat job: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }

    /**
     * Get active parent jobs for an organization
     * GET /api/v1/organizations/:organizationId/jobs/active
     * Requires: Service authentication or ORG_VIEW permission
     */
    static async getActiveJobs(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;

            if (!organizationId) {
                return ResponseUtil.error(
                    res,
                    'Organization ID is required',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const activeJobs =
                await ServiceJobService.getActiveJobs(organizationId);

            return ResponseUtil.success(res, activeJobs);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to get active jobs: ${errorMessage}`,
                500,
                'INTERNAL_ERROR',
            );
        }
    }
}
