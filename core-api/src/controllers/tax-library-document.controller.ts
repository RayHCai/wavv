import { Response } from 'express';

import { DocumentService } from '@/services/document.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';
import { ServiceAuthRequest } from '@/types';

export class TaxLibraryDocumentController {
    static async getOrganizationDocuments(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { organizationId } = req.params;

        if (!organizationId) {
            ResponseUtil.error(res, 'Organization ID is required', 400);
            return;
        }

        if (
            !req.authContext ||
            req.authContext.organizationId !== organizationId
        ) {
            throw new ForbiddenError(
                'You do not have permission to access these documents',
            );
        }

        try {
            const documents =
                await DocumentService.findTaxLibraryDocumentsByOrganizationId(
                    organizationId,
                );

            const taxLibraryDocuments = documents.map((doc) => ({
                id: doc.id,
                organizationId: doc.organizationId,
                documentId: doc.id,
                createdAt: doc.createdAt,
                updatedAt: doc.updatedAt,
                document: {
                    id: doc.id,
                    filename: doc.filename,
                    originalName: doc.originalName,
                    filesize: doc.filesize,
                    mimeType: doc.mimeType,
                    status: doc.status,
                    createdAt: doc.createdAt,
                    updatedAt: doc.updatedAt,
                    uploadedByUser: doc.createdBy ?? null,
                    sharepointSite: doc.sharepointSite ?? null,
                },
            }));

            ResponseUtil.success(res, { taxLibraryDocuments });
        }
        catch (error) {
            logger.error('Error fetching tax library documents', {
                error,
                organizationId,
            });
            ResponseUtil.error(
                res,
                'Error fetching tax library documents',
                500,
            );
        }
    }
}
