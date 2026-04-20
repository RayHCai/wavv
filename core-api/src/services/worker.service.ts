import { config } from '../config/env';
import { logger } from '../utils/logger';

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

export interface ChunksResponse {
    chunks: ChunkDetail[];
    not_found: string[];
}

/**
 * Single chunk returned by the RAG retrieval pipeline.
 * Mirrors the shape documented by the worker service retrieval endpoints.
 */
export interface RetrievedChunk {
    chunk_id: string;
    document_id: string;
    content: string;
    score: number;
    parent_id?: string | null;
    section_header?: string | null;
    page_number?: number | null;
    doc_type?: string | null;
    tax_year?: number | null;
    entity_name?: string | null;
    jurisdiction?: string | null;
    original_filename?: string | null;
    is_table?: boolean | null;
    filer_code?: string | null;
    binder_code?: string | null;
    document_number?: string | null;
    document_category?: string | null;
}

/**
 * Metadata surfaced by the retrieval pipeline (query analysis, filter cascade, etc.).
 * All fields are optional so the worker can evolve the payload without breaking clients.
 */
export interface RetrieveMetadata {
    num_candidates?: number;
    num_reranked?: number;
    query_type?: string;
    alpha?: number;
    filters?: Record<string, unknown>;
    reformulated_query?: string;
    chat_mode?: string;
    doc_type_category?: string | null;
    relaxation_level_used?: number;
    broadening_triggered?: boolean;
    broadening_reason?: string | null;
    entity_resolved?: boolean;
    error?: string;
    [key: string]: unknown;
}

export interface RetrieveResponse {
    query: string;
    chunks: RetrievedChunk[];
    metadata: RetrieveMetadata;
}

export interface RetrieveParams {
    query: string;
    organizationId: string;
    topK?: number;
}

export class WorkerService {
    private static get baseUrl() {
        const raw = config.workerService.baseUrl;
        return raw.endsWith('/') ? raw : `${raw}/`;
    }

    /**
     * Retrieve a single chunk by ID from the Worker Service
     */
    static async getChunkById(
        chunkId: string,
        organizationId: string,
    ): Promise<ChunkDetail | null> {
        const url = `${this.baseUrl}api/v1/chunks/${encodeURIComponent(chunkId)}?organization_id=${encodeURIComponent(organizationId)}`;

        logger.info('Fetching chunk from Worker Service', {
            url,
            chunkId,
            organizationId,
        });

        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'X-Service-Secret': config.auth.workerServiceSecret,
                },
            });

            if (response.status === 404) {
                return null;
            }

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(
                    `Worker Service returned ${response.status}: ${errorText}`,
                );
            }

            return (await response.json()) as ChunkDetail;
        }
        catch (error) {
            logger.error('Failed to fetch chunk from Worker Service', {
                error,
                chunkId,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Retrieve chunk details by their IDs from the Worker Service.
     * Fetches each chunk individually via GET since the worker only
     * exposes a single-chunk endpoint.
     */
    static async getChunksByIds(
        chunkIds: string[],
        organizationId: string,
    ): Promise<ChunksResponse> {
        logger.info('Fetching chunks from Worker Service', {
            numChunkIds: chunkIds.length,
            organizationId,
        });

        const results = await Promise.allSettled(
            chunkIds.map((id) => this.getChunkById(id, organizationId)),
        );

        const chunks: ChunkDetail[] = [];
        const notFound: string[] = [];

        for (let i = 0; i < results.length; i++) {
            const result = results[i];
            if (result.status === 'fulfilled' && result.value) {
                chunks.push(result.value);
            }
            else {
                notFound.push(chunkIds[i]);
            }
        }

        logger.info('Chunks retrieved from Worker Service', {
            numFound: chunks.length,
            numNotFound: notFound.length,
        });

        return { chunks, not_found: notFound };
    }

    /**
     * POST a RAG retrieval query to the Worker Service's internal collection
     * (TaxLibrary — tax regulations, IRC guidance, reference materials).
     */
    static async retrieveInternal(
        params: RetrieveParams,
    ): Promise<RetrieveResponse> {
        return this.doRetrieve('retrieve-internal', params);
    }

    /**
     * POST a RAG retrieval query to the Worker Service's external collection
     * (TaxDocuments — client-uploaded tax returns, workpapers, correspondence).
     */
    static async retrieveExternal(
        params: RetrieveParams,
    ): Promise<RetrieveResponse> {
        return this.doRetrieve('retrieve-external', params);
    }

    private static async doRetrieve(
        endpoint: 'retrieve-internal' | 'retrieve-external',
        params: RetrieveParams,
    ): Promise<RetrieveResponse> {
        const url = `${this.baseUrl}api/v1/tasks/${endpoint}`;

        const body: Record<string, unknown> = {
            query: params.query,
            organization_id: params.organizationId,
        };
        if (typeof params.topK === 'number') {
            body.top_k = params.topK;
        }

        logger.info('Posting retrieval query to Worker Service', {
            url,
            endpoint,
            organizationId: params.organizationId,
            topK: params.topK,
        });

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.auth.workerServiceSecret,
                },
                body: JSON.stringify(body),
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(
                    `Worker Service /${endpoint} returned ${response.status}: ${errorText}`,
                );
            }

            return (await response.json()) as RetrieveResponse;
        }
        catch (error) {
            logger.error('Failed to retrieve chunks from Worker Service', {
                error,
                endpoint,
                organizationId: params.organizationId,
            });
            throw error;
        }
    }

    /**
     * Parse citation IDs from a chat response string.
     * Handles [ID: chunk_id], [DOC: chunk_id], and grouped formats.
     */
    static parseCitationIds(response: string): string[] {
        const ids = new Set<string>();
        // Match any bracket containing at least one "ID:" or "DOC:" token
        const bracketPattern = /\[([^\]]*(?:ID|DOC):[^\]]*)\]/gi;
        let bracketMatch;
        while ((bracketMatch = bracketPattern.exec(response)) !== null) {
            // Extract each ID that follows an "ID:" or "DOC:" prefix
            const idPattern = /(?:ID|DOC):\s*([^\],\s]+)/gi;
            let idMatch;
            while ((idMatch = idPattern.exec(bracketMatch[1])) !== null) {
                ids.add(idMatch[1]);
            }
        }
        return Array.from(ids);
    }
}
