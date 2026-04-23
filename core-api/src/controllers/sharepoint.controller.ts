import { Response } from 'express';

import { SharePointService } from '@/services/sharepoint.service';
import { DocumentService } from '@/services/document.service';
import { SQSService } from '@/services/sqs.service';
import { s3Service } from '@/services/s3.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { requireUser, handleControllerError } from '@/utils/controller-helpers';

export class SharePointController {
    /**
     * Get all SharePoint sites the user has access to
     * GET /api/v1/sharepoint/sites
     */
    static async getSites(req: ServiceAuthRequest, res: Response) {
        try {
            // Find user by Clerk ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Fetch SharePoint sites
            const sitesResponse = await SharePointService.getUserSites(user.id);

            return ResponseUtil.success(res, sitesResponse);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch SharePoint sites');
        }
    }

    /**
     * Save user's selected SharePoint sites
     * POST /api/v1/sharepoint/sites/selected
     */
    static async saveSelectedSites(req: ServiceAuthRequest, res: Response) {
        try {
            // Find user by Clerk ID
            const user = await requireUser(req, res);
            if (!user) return;

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User is not part of an organization',
                    400,
                    'NO_ORGANIZATION',
                );
            }

            // Validate request body
            const { sites } = req.body;

            if (!Array.isArray(sites)) {
                return ResponseUtil.error(
                    res,
                    'Invalid request: sites must be an array',
                    400,
                    ErrorCode.BAD_REQUEST,
                );
            }

            // Validate each site has required fields
            for (const site of sites) {
                if (!site.id || !site.name || !site.webUrl) {
                    return ResponseUtil.error(
                        res,
                        'Each site must have id, name, and webUrl',
                        400,
                        'INVALID_REQUEST',
                    );
                }
            }

            // Determine which sites are being removed before saving
            const currentSites = await SharePointService.getSelectedSites(
                user.organizationId,
            );
            const newSiteIds = new Set(sites.map((s: { id: string }) => s.id));
            const removedSites = currentSites.filter(
                (s) => !newSiteIds.has(s.siteId),
            );

            // Save organization's selected sites
            const savedSites = await SharePointService.saveSelectedSites(
                user.organizationId,
                sites,
            );

            // Trigger deletion for documents belonging to removed sites (fire-and-forget)
            if (removedSites.length > 0) {
                SharePointController.cleanupRemovedSiteDocuments(
                    removedSites.map((s) => s.id),
                    user.organizationId,
                ).catch((err) => {
                    logger.error(
                        'Failed to clean up documents for removed SharePoint sites',
                        {
                            organizationId: user.organizationId,
                            removedSiteIds: removedSites.map((s) => s.siteId),
                            error: err instanceof Error ? err.message : err,
                        },
                    );
                });
            }

            // Trigger ingestion for the newly selected sites (fire-and-forget)
            // A failure here (e.g. SQS credentials not configured) should not
            // prevent the user from completing onboarding.
            SharePointService.ingestOrganizationSharePoint(
                user.organizationId,
                {
                    clerkId: req.clerkUserId!,
                    userId: user.id,
                },
            ).catch((err) => {
                logger.error('Failed to trigger SharePoint ingestion', {
                    organizationId: user.organizationId,
                    error: err instanceof Error ? err.message : err,
                });
            });

            return ResponseUtil.success(res, { selectedSites: savedSites });
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'save selected SharePoint sites',
            );
        }
    }

    /**
     * Get selected SharePoint sites for the current user's organization
     * GET /api/v1/sharepoint/sites/selected
     */
    static async getSelectedSites(req: ServiceAuthRequest, res: Response) {
        try {
            // Find user by Clerk ID
            const user = await requireUser(req, res);
            if (!user) return;

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User is not part of an organization',
                    400,
                    'NO_ORGANIZATION',
                );
            }

            // Get selected sites for the organization
            const selectedSites = await SharePointService.getSelectedSites(
                user.organizationId,
            );

            return ResponseUtil.success(res, { selectedSites });
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'fetch selected SharePoint sites',
            );
        }
    }

    /**
     * Get a single SharePoint site by ID
     * GET /api/v1/sharepoint/sites/:siteId
     * Service-to-service auth required
     */
    static async getSiteById(req: ServiceAuthRequest, res: Response) {
        try {
            const { siteId } = req.params;

            if (!siteId) {
                return ResponseUtil.error(
                    res,
                    'Site ID is required',
                    400,
                    ErrorCode.BAD_REQUEST,
                );
            }

            // Fetch the site by ID
            const site = await SharePointService.getSiteById(siteId);

            return ResponseUtil.success(res, site);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';

            // Check if site was not found
            if (errorMessage.includes('not found')) {
                return ResponseUtil.error(
                    res,
                    `SharePoint site not found`,
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            return handleControllerError(res, error, 'fetch SharePoint site');
        }
    }

    /**
     * Clean up documents associated with removed SharePoint sites.
     * Sets each document to DELETING, removes S3 files, and publishes
     * SQS deletion messages for Weaviate cleanup.
     */
    private static async cleanupRemovedSiteDocuments(
        removedSiteDbIds: string[],
        organizationId: string,
    ): Promise<void> {
        const documents =
            await DocumentService.findDocumentsBySiteIds(removedSiteDbIds);

        if (documents.length === 0) return;

        logger.info('Cleaning up documents for removed SharePoint sites', {
            organizationId,
            documentCount: documents.length,
            siteIds: removedSiteDbIds,
        });

        for (const doc of documents) {
            try {
                const deletingDoc = await DocumentService.deleteDocument(
                    doc.id,
                );
                if (!deletingDoc) continue;

                // Delete S3 files (non-blocking)
                const s3Deletions = [];
                if (doc.s3Key) {
                    s3Deletions.push(
                        s3Service
                            .deleteFile(doc.s3Key)
                            .catch((err) =>
                                logger.error(
                                    'Failed to delete S3 file for removed SharePoint doc',
                                    {
                                        error: err,
                                        s3Key: doc.s3Key,
                                        documentId: doc.id,
                                    },
                                ),
                            ),
                    );
                }
                if (doc.ocrS3Key) {
                    s3Deletions.push(
                        s3Service
                            .deleteFile(doc.ocrS3Key)
                            .catch((err) =>
                                logger.error(
                                    'Failed to delete OCR S3 file for removed SharePoint doc',
                                    {
                                        error: err,
                                        ocrS3Key: doc.ocrS3Key,
                                        documentId: doc.id,
                                    },
                                ),
                            ),
                    );
                }
                await Promise.all(s3Deletions);

                // Publish SQS deletion message for Weaviate cleanup
                await SQSService.publishMessage({
                    messageType: 'delete-document',
                    data: {
                        documentId: doc.id,
                        organizationId,
                        s3Key: doc.s3Key,
                        ocrS3Key: doc.ocrS3Key,
                    },
                    queueUrl: config.aws.sqs.deletionQueueUrl,
                }).catch((sqsErr) => {
                    logger.error(
                        'Failed to publish deletion SQS message for SharePoint doc',
                        { error: sqsErr, documentId: doc.id },
                    );
                });
            }
            catch (err) {
                logger.error(
                    'Failed to delete document for removed SharePoint site',
                    { error: err, documentId: doc.id },
                );
            }
        }
    }
}
