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
     * Retrieve chunk details by their IDs from the Worker Service
     * Searches across all provided SharePoint sites
     */
    static async getChunksByIds(
        chunkIds: string[],
        sharepointSiteIds: string[],
    ): Promise<ChunksResponse> {
        const url = `${this.baseUrl}/api/v1/chunks`;

        logger.info('Fetching chunks from Worker Service', {
            numChunkIds: chunkIds.length,
            numSites: sharepointSiteIds.length,
        });

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.auth.serviceSecret,
                },
                body: JSON.stringify({
                    chunk_ids: chunkIds,
                    sharepoint_site_ids: sharepointSiteIds,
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
                numSites: sharepointSiteIds.length,
            });
            throw error;
        }
    }

    /**
     * Parse citation IDs from a chat response string
     * Citations are in the format [ID: chunk_id]
     */
    static parseCitationIds(response: string): string[] {
        const citationPattern = /\[ID:\s*([^\]]+)\]/g;
        const matches = response.matchAll(citationPattern);
        const ids = new Set<string>();

        for (const match of matches) {
            ids.add(match[1].trim());
        }

        return Array.from(ids);
    }
}
