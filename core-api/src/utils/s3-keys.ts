import { DocumentSource } from '@prisma/client';

/**
 * Generate the canonical S3 key for a document based on its source.
 *
 * MUST be called after the document record is created (needs document.id).
 *
 * Key patterns:
 *   SHAREPOINT, USER_UPLOAD -> taxdocuments/{organizationId}/{documentId}-{filename}
 *   WAVV                    -> taxresearch/{documentId}-{filename}
 *   TAX_LIBRARY             -> taxlibrary/{organizationId}/{documentId}-{filename}
 */
export function generateS3Key(params: {
    source: DocumentSource;
    documentId: string;
    organizationId?: string;
    filename: string;
}): string {
    const { source, documentId, organizationId, filename } = params;
    const suffix = `${documentId}-${filename}`;

    switch (source) {
    case 'SHAREPOINT':
    case 'USER_UPLOAD':
        return `taxdocuments/${organizationId}/${suffix}`;
    case 'WAVV':
        return `taxresearch/${suffix}`;
    case 'TAX_LIBRARY':
        return `taxlibrary/${organizationId}/${suffix}`;
    case 'AGENT':
        return `agent-outputs/${organizationId}/${suffix}`;
    default:
        return `taxdocuments/${organizationId}/${suffix}`;
    }
}
