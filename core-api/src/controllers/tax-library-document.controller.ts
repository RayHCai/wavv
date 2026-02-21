import { Response } from 'express';

import { TaxLibraryDocumentService } from '@/services/tax-library-document.service';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';

import { ServiceAuthRequest } from '@/types';
import { hasPermission } from '@/middleware/permissions';

export class TaxLibraryDocumentController {
    /**
     * Fetch all TaxLibraryDocuments for an organization
     * Returns the TaxLibraryDocument associations along with full document information
     */
    static async getOrganizationTaxLibraryDocuments(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { organizationId } = req.params;

        if (!organizationId) {
            ResponseUtil.error(res, 'Organization ID is required', 400);
            return;
        }

        try {
            // Permission check
            const userHasPermission = hasPermission(
                req.authContext,
                'ORG_VIEW',
                { organizationId },
            );

            if (!userHasPermission) {
                throw new ForbiddenError(
                    'You do not have permission to view TaxLibraryDocuments for this organization',
                );
            }

            const taxLibraryDocuments =
                await TaxLibraryDocumentService.findTaxLibraryDocumentsByOrganizationId(
                    organizationId,
                );

            logger.info('Fetched TaxLibraryDocuments for organization', {
                organizationId,
                count: taxLibraryDocuments.length,
            });

            ResponseUtil.success(res, {
                taxLibraryDocuments,
                count: taxLibraryDocuments.length,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error(
                'Error fetching TaxLibraryDocuments for organization',
                {
                    error,
                    organizationId,
                },
            );
            ResponseUtil.error(res, 'Error fetching TaxLibraryDocuments', 500);
        }
    }
}
