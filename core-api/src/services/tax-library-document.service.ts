import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateTaxLibraryDocumentParams {
    organizationId: string;
    documentId: string;
}

export class TaxLibraryDocumentService {
    /**
     * Create a TaxLibraryDocument association
     * Links a document to an organization's tax library
     */
    static async createTaxLibraryDocument(
        params: CreateTaxLibraryDocumentParams,
    ) {
        const { organizationId, documentId } = params;

        try {
            // Check if association already exists
            const existing = await prisma.taxLibraryDocument.findUnique({
                where: {
                    organizationId_documentId: {
                        organizationId,
                        documentId,
                    },
                },
            });

            if (existing) {
                logger.info('TaxLibraryDocument association already exists', {
                    taxLibraryDocumentId: existing.id,
                    organizationId,
                    documentId,
                });
                return {
                    taxLibraryDocument: existing,
                    wasExisting: true,
                };
            }

            // Create new association
            const taxLibraryDocument = await prisma.taxLibraryDocument.create({
                data: {
                    organizationId,
                    documentId,
                },
            });

            logger.info('TaxLibraryDocument association created', {
                taxLibraryDocumentId: taxLibraryDocument.id,
                organizationId,
                documentId,
            });

            return {
                taxLibraryDocument,
                wasExisting: false,
            };
        }
        catch (error) {
            logger.error('Error creating TaxLibraryDocument', {
                error,
                organizationId,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Find a TaxLibraryDocument by ID
     */
    static async findTaxLibraryDocumentById(id: string) {
        try {
            const taxLibraryDocument =
                await prisma.taxLibraryDocument.findUnique({
                    where: { id },
                    include: {
                        document: true,
                    },
                });

            return taxLibraryDocument;
        }
        catch (error) {
            logger.error('Error finding TaxLibraryDocument by ID', {
                error,
                id,
            });
            throw error;
        }
    }

    /**
     * Delete a TaxLibraryDocument association
     */
    static async deleteTaxLibraryDocument(id: string) {
        try {
            await prisma.taxLibraryDocument.delete({
                where: { id },
            });

            logger.info('TaxLibraryDocument association deleted', {
                taxLibraryDocumentId: id,
            });

            return true;
        }
        catch (error) {
            logger.error('Error deleting TaxLibraryDocument', {
                error,
                id,
            });
            throw error;
        }
    }

    /**
     * Find all TaxLibraryDocuments for an organization
     */
    static async findTaxLibraryDocumentsByOrganizationId(
        organizationId: string,
    ) {
        try {
            const taxLibraryDocuments =
                await prisma.taxLibraryDocument.findMany({
                    where: {
                        organizationId,
                        document: {
                            deletedAt: null,
                        },
                    },
                    include: {
                        document: {
                            include: {
                                uploadedByUser: {
                                    select: {
                                        id: true,
                                        email: true,
                                    },
                                },
                                sharepointSite: {
                                    select: {
                                        id: true,
                                        siteId: true,
                                        siteName: true,
                                    },
                                },
                            },
                        },
                    },
                    orderBy: {
                        createdAt: 'desc',
                    },
                });

            return taxLibraryDocuments;
        }
        catch (error) {
            logger.error(
                'Error finding TaxLibraryDocuments by organization ID',
                {
                    error,
                    organizationId,
                },
            );
            throw error;
        }
    }
}

export const taxLibraryDocumentService = new TaxLibraryDocumentService();
