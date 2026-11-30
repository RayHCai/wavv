import { config } from '../config/env';
import { logger } from '../utils/logger';

export interface TriggerCrawlOptions {
    overrideUrls?: string[];
}

export interface TriggerCrawlResponse {
    cycle_id: string;
    source_id: string;
    task_id: string;
    triggered_by: string;
    status: string;
}

export interface TriggerGeneralCrawlResponse {
    dispatched: number;
    cycles: TriggerCrawlResponse[];
}

export class CrawlerService {
    private static baseUrl = config.crawlerService.baseUrl;

    /**
     * Trigger a manual crawl for a given source via the crawler-service.
     */
    static async triggerCrawl(
        sourceId: string,
        options?: TriggerCrawlOptions,
    ): Promise<TriggerCrawlResponse> {
        const url = `${this.baseUrl}/api/v1/crawl/trigger`;

        logger.info('Triggering manual crawl', { sourceId });

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Service-Secret': config.crawlerService.serviceSecret,
            },
            body: JSON.stringify({
                source_id: sourceId,
                override_urls: options?.overrideUrls || null,
            }),
        });

        if (!response.ok) {
            const errorText = await response.text();
            logger.error('Crawler service trigger failed', {
                sourceId,
                status: response.status,
                error: errorText,
            });
            throw new Error(
                `Crawler service returned ${response.status}: ${errorText}`,
            );
        }

        const data = (await response.json()) as TriggerCrawlResponse;

        logger.info('Manual crawl triggered successfully', {
            sourceId,
            cycleId: data.cycle_id,
            taskId: data.task_id,
        });

        return data;
    }

    /**
     * Trigger a general crawl across all eligible sources.
     */
    static async triggerGeneralCrawl(): Promise<TriggerGeneralCrawlResponse> {
        const url = `${this.baseUrl}/api/v1/crawl/trigger-all`;

        logger.info('Triggering general crawl');

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Service-Secret': config.crawlerService.serviceSecret,
            },
        });

        if (!response.ok) {
            const errorText = await response.text();
            logger.error('Crawler service general trigger failed', {
                status: response.status,
                error: errorText,
            });
            throw new Error(
                `Crawler service returned ${response.status}: ${errorText}`,
            );
        }

        const data = (await response.json()) as TriggerGeneralCrawlResponse;

        logger.info('General crawl triggered successfully', {
            dispatched: data.dispatched,
        });

        return data;
    }
}
