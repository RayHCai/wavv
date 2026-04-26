import {
    apiRequest,
    API_BASE_URL,
    type Document,
    type DocumentSource,
} from './core';

// Organization Document types
export interface OrganizationDocument {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status:
        | 'UPLOADING'
        | 'PROCESSING'
        | 'EMBEDDING'
        | 'READY'
        | 'FAILED'
        | 'FAILED_CORRUPTED'
        | 'FAILED_UNSUPPORTED'
        | 'FAILED_TOO_LARGE'
        | 'FAILED_PROCESSING'
        | 'FAILED_EMBEDDING'
        | 'DELETING'
        | 'DELETED';
    source?: DocumentSource;
    createdAt: string;
    updatedAt: string;
    sharepointSite?: {
        siteName: string;
    };
}

export interface OrganizationDocumentsResponse {
    documents: OrganizationDocument[];
}

export interface PaginatedDocumentsResponse {
    documents: OrganizationDocument[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    statusCounts: {
        all: number;
        ready: number;
        processing: number;
        failed: number;
    };
}

export interface DocumentListParams {
    page?: number;
    limit?: number;
    status?: string;
    search?: string;
    source?: string;
    type?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
}

export interface DocumentDetail extends OrganizationDocument {
    sourceType?: string;
    sourceUrl?: string;
    organizationId?: string;
    chunks?: Array<{
        id: string;
        content: string;
        metadata?: Record<string, unknown>;
    }>;
}

export interface DocumentSearchResult {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status: string;
    source: string;
    createdAt: string;
}

// Chunk types
export interface ChunkDetail {
    chunk_id: string;
    document_id: string;
    content: string;
    page_number: number | null;
    section_header: string | null;
    doc_type: string;
    tax_year: number;
    parent_id: string | null;
    sibling_index: number | null;
    total_siblings: number | null;
    sharepoint_site_id: string | null;
    entity_name?: string;
    original_filename?: string;
    filer_code?: string;
    binder_code?: string;
    document_number?: string;
    is_table?: boolean;
}

// Job types
export type ServiceJobStatus =
    | 'PENDING'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'FAILED';
export type DocumentStatusPhase = 'UPLOADING' | 'PROCESSING' | 'EMBEDDING';

export interface ServiceJobChild {
    id: string;
    jobName: string;
    status: ServiceJobStatus;
    createdAt: string;
}

export interface ServiceJob {
    id: string;
    jobName: string;
    description: string;
    status: ServiceJobStatus;
    documentStatusPhase: DocumentStatusPhase | null;
    triggeredBy: string;
    documentId: string | null;
    organizationId: string;
    parentJobId: string | null;
    sharepointSiteId: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
    organization: {
        id: string;
        name: string;
    };
    parentJob: {
        id: string;
        jobName: string;
    } | null;
    childJobs: ServiceJobChild[];
}

// Tax Library types
export interface TaxLibraryDocument {
    id: string;
    organizationId: string;
    documentId: string;
    createdAt: string;
    updatedAt: string;
    document: {
        id: string;
        filename: string;
        originalName: string;
        filesize: number;
        mimeType: string;
        status: string;
        createdAt: string;
        updatedAt: string;
        uploadedByUser: {
            id: string;
            email: string;
        } | null;
        sharepointSite: {
            id: string;
            siteId: string;
            siteName: string;
        } | null;
    };
}

export interface TaxLibraryDocumentsResponse {
    taxLibraryDocuments: TaxLibraryDocument[];
}

// ─── API Objects ─────────────────────────────────────────────────────────────

export const documentsApi = {
    getOrganizationDocuments: async (token: string, organizationId: string) => {
        return apiRequest<
            OrganizationDocument[] | OrganizationDocumentsResponse
        >(`/api/v1/documents/organization/${organizationId}`, {
            method: 'GET',
            token,
        });
    },

    getOrganizationDocumentsPaginated: async (
        token: string,
        organizationId: string,
        params: DocumentListParams = {},
    ) => {
        const searchParams = new URLSearchParams();
        searchParams.set('page', String(params.page || 1));
        searchParams.set('limit', String(params.limit || 50));
        if (params.status) searchParams.set('status', params.status);
        if (params.search) searchParams.set('search', params.search);
        if (params.source) searchParams.set('source', params.source);
        if (params.type) searchParams.set('type', params.type);
        if (params.sortBy) searchParams.set('sortBy', params.sortBy);
        if (params.sortOrder) searchParams.set('sortOrder', params.sortOrder);

        return apiRequest<PaginatedDocumentsResponse>(
            `/api/v1/documents/organization/${organizationId}?${searchParams.toString()}`,
            { method: 'GET', token },
        );
    },

    getDocument: async (token: string, documentId: string) => {
        return apiRequest<{ document: DocumentDetail }>(
            `/api/v1/documents/${documentId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    retryDocument: async (token: string, documentId: string) => {
        return apiRequest<OrganizationDocument>(
            `/api/v1/documents/${documentId}/reprocess`,
            {
                method: 'POST',
                token,
            },
        );
    },

    reembedDocument: async (
        token: string,
        documentId: string,
        resume = false,
    ) => {
        return apiRequest<OrganizationDocument>(
            `/api/v1/documents/${documentId}/reembed`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ resume }),
            },
        );
    },
};

export const jobsApi = {
    getJobsByDocument: async (token: string, documentId: string) => {
        return apiRequest<ServiceJob[]>(
            `/api/v1/jobs/by-document/${documentId}`,
            {
                method: 'GET',
                token,
            },
        );
    },
};

export const taxLibraryApi = {
    getOrganizationDocuments: async (token: string, organizationId: string) => {
        return apiRequest<TaxLibraryDocumentsResponse>(
            `/api/v1/tax-library-documents/organization/${organizationId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    uploadDocument: async (
        token: string,
        organizationId: string,
        file: File,
    ) => {
        const uploadUrlResponse = await fetch(
            `${API_BASE_URL}/api/v1/documents/upload`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    files: [file.name],
                    organizationId,
                    source: 'library',
                }),
            },
        );

        if (!uploadUrlResponse.ok) {
            throw new Error('Failed to get upload URL');
        }

        const uploadUrlData = await uploadUrlResponse.json();
        const uploadInfo = uploadUrlData.data.uploadUrls?.[0];

        if (!uploadInfo?.url) {
            throw new Error('No signed URL returned from server');
        }

        const signedUrl = uploadInfo.url;

        const s3Response = await fetch(signedUrl, {
            method: 'PUT',
            headers: {
                'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
        });

        if (!s3Response.ok) {
            throw new Error('Failed to upload file to S3');
        }

        return uploadUrlData;
    },

    deleteDocument: async (token: string, documentId: string) => {
        return apiRequest<{ message: string }>(
            `/api/v1/tax-library-documents/${documentId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};

export const documentApi = {
    search: async (token: string, query: string, limit = 20) => {
        return apiRequest<DocumentSearchResult[]>(
            `/api/v1/documents/search?q=${encodeURIComponent(query)}&limit=${limit}`,
            { method: 'GET', token },
        );
    },

    uploadForTask: async (
        token: string,
        organizationId: string,
        file: File,
    ): Promise<string> => {
        const res = await fetch(`${API_BASE_URL}/api/v1/documents/upload`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                files: [file.name],
                organizationId,
                source: 'task',
            }),
        });
        if (!res.ok) throw new Error('Failed to get upload URL');
        const json = await res.json();
        const uploadInfo = json.data.uploadUrls?.[0];
        if (!uploadInfo?.url) throw new Error('No signed URL returned');

        const s3Res = await fetch(uploadInfo.url, {
            method: 'PUT',
            headers: {
                'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
        });
        if (!s3Res.ok) throw new Error('Failed to upload file to S3');

        return uploadInfo.documentId as string;
    },

    getDownloadUrl: async (token: string, documentId: string) => {
        return apiRequest<{
            signedS3Url: string;
            filename: string;
            originalName: string;
            mimeType?: string;
            source?: DocumentSource;
            metadata?: Record<string, unknown> | null;
        }>(`/api/v1/documents/${documentId}/download-url`, {
            method: 'GET',
            token,
        });
    },

    getSpreadsheetPreview: async (token: string, documentId: string) => {
        return apiRequest<{
            sheets: {
                name: string;
                rows: (string | number | boolean | null)[][];
                colCount: number;
            }[];
            truncated: boolean;
        }>(`/api/v1/documents/${documentId}/spreadsheet-preview`, {
            method: 'GET',
            token,
        });
    },

    listForOrganization: async (token: string, organizationId: string) => {
        return apiRequest<{ documents: Document[] }>(
            `/api/v1/documents/organization/${organizationId}`,
            { method: 'GET', token },
        );
    },
};
