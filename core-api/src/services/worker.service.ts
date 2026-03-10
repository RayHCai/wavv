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
}

export interface ChunksResponse {
    chunks: ChunkDetail[];
    not_found: string[];
}

export class WorkerService {
    private static baseUrl = config.workerService.baseUrl;

    /**
     * Retrieve a single chunk by ID from the Worker Service
     */
    static async getChunkById(
        chunkId: string,
        organizationId: string,
    ): Promise<ChunkDetail | null> {
        const url = `${this.baseUrl}api/v1/chunks/${encodeURIComponent(chunkId)}?organization_id=${encodeURIComponent(organizationId)}`;

        logger.info('Fetching chunk from Worker Service', {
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
     * Retrieve chunk details by their IDs from the Worker Service
     * Searches across the specified organization
     */
    static async getChunksByIds(
        chunkIds: string[],
        organizationId: string,
    ): Promise<ChunksResponse> {
        const url = `${this.baseUrl}api/v1/chunks`;

        logger.info('Fetching chunks from Worker Service', {
            numChunkIds: chunkIds.length,
            organizationId,
        });

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.auth.workerServiceSecret,
                },
                body: JSON.stringify({
                    chunk_ids: chunkIds,
                    organization_id: organizationId,
                }),
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(
                    `Worker Service returned ${response.status}: ${errorText}`,
                );
            }

            const data = (await response.json()) as ChunksResponse;

            logger.info('Chunks retrieved from Worker Service', {
                numFound: data.chunks.length,
                numNotFound: data.not_found.length,
            });

            return data;
        }
        catch (error) {
            logger.error('Failed to fetch chunks from Worker Service', {
                error,
                numChunkIds: chunkIds.length,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Parse citation IDs from a chat response string.
     * Handles both single [ID: chunk_id] and grouped [ID: id1, ID: id2, ...] formats.
     */
    static parseCitationIds(response: string): string[] {
        const ids = new Set<string>();
        // Match any bracket that contains at least one "ID:" token
        const bracketPattern = /\[([^\]]*ID:[^\]]*)\]/gi;
        let bracketMatch;
        while ((bracketMatch = bracketPattern.exec(response)) !== null) {
            // Extract each hex ID that follows an "ID:" prefix within the bracket
            const idPattern = /ID:\s*([0-9a-f]{8,})/gi;
            let idMatch;
            while ((idMatch = idPattern.exec(bracketMatch[1])) !== null) {
                ids.add(idMatch[1]);
            }
        }
        return Array.from(ids);
    }
}
