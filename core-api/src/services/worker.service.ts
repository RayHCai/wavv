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
