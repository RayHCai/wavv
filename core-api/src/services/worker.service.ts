import { config } from '../config/env';
import { logger } from '../utils/logger';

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

/**
 * Single item returned by the PM retrieval pipeline.
 * Mirrors the PmRetrievedItem schema from the worker service.
 */
export interface PmRetrievedItem {
    entity_id: string;
    entity_type: string;
    content: string;
    score: number;
    project_id?: string;
    project_name?: string;
    task_id?: string;
    task_name?: string;
    task_number?: number;
    section_name?: string;
    approval_status?: string;
    due_date?: string;
    created_by?: string;
    created_by_name?: string;
    assignees?: string[];
    is_resolved?: boolean;
    created_at?: string;
    updated_at?: string;
}

export interface PmRetrieveResponse {
    query: string;
    items: PmRetrievedItem[];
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

    /**
     * POST a RAG retrieval query to the Worker Service's PM collection
     * (ProjectManagement — projects, tasks, comments).
     */
    static async retrievePm(
        params: RetrieveParams,
    ): Promise<PmRetrieveResponse> {
        return this.doRetrieve<PmRetrieveResponse>('retrieve-pm', params);
    }

    private static async doRetrieve<T = RetrieveResponse>(
        endpoint: 'retrieve-internal' | 'retrieve-external' | 'retrieve-pm',
        params: RetrieveParams,
    ): Promise<T> {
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

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 55_000);

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.auth.workerServiceSecret,
                },
                body: JSON.stringify(body),
                signal: controller.signal,
            });

            if (!response.ok) {
                const errorText = await response.text();
                const err = new Error(
                    `Worker Service /${endpoint} returned ${response.status}: ${errorText}`,
                );
                (err as any).statusCode = response.status;
                throw err;
            }

            return (await response.json()) as T;
        }
        catch (error) {
            logger.error('Failed to retrieve chunks from Worker Service', {
                error,
                endpoint,
                organizationId: params.organizationId,
            });
            throw error;
        }
        finally {
            clearTimeout(timeoutId);
        }
    }
}
