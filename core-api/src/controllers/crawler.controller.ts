import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { prisma } from '@/lib/prisma';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';

export class CrawlerController {
    /**
     * GET /crawl-sources
     * All crawl sources with URL and cycle counts.
     */
    static async getCrawlSources(_req: ServiceAuthRequest, res: Response) {
        try {
            const sources = await prisma.crawlSource.findMany({
                include: {
                    _count: {
                        select: { urls: true, cycles: true },
                    },
                },
                orderBy: { createdAt: 'desc' },
            });

            return ResponseUtil.success(res, sources);
        }
        catch (error) {
            logger.error('Crawl sources error', { error });
            return ResponseUtil.error(
                res,
                'Failed to fetch crawl sources',
                500,
            );
        }
    }

    /**
     * POST /cycles
     * Create a new crawl cycle row.
     */
    static async createCrawlCycle(req: ServiceAuthRequest, res: Response) {
        const {
            sourceId,
            status,
            triggeredBy,
            budgetMaxPages,
            ...optionalFields
        } = req.body;

        if (
            !sourceId ||
            !triggeredBy ||
            budgetMaxPages === null ||
            budgetMaxPages === undefined
        ) {
            return ResponseUtil.error(
                res,
                'sourceId, triggeredBy, and budgetMaxPages are required',
                400,
            );
        }

        try {
            const source = await prisma.crawlSource.findUnique({
                where: { id: sourceId },
            });

            if (!source) {
                return ResponseUtil.error(
                    res,
                    'Crawl source not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const allowedOptional = [
                'pagesVisited',
                'pagesSkipped',
                'budgetExhausted',
                'navigationUrlsDiscovered',
                'contentUrlsDiscovered',
                'contentUrlsChanged',
                'contentUrlsUnchanged',
                'deterministicClassifierHits',
                'llmClassifierHits',
                'llmClassifierCostUsd',
                'httpFetches',
                'headlessEscalations',
                'downloadFailures',
                'metadataExtractionFailures',
                'botDetectionHits',
                'lowConfidenceClassifications',
                'rateLimitDelayTotalSeconds',
                'robotsTxtViolations',
                'failureReason',
                'errorLog',
                'endedAt',
                'durationMs',
                'crawlStrategy',
            ];

            const data: Record<string, any> = {
                sourceId,
                status: status || 'RUNNING',
                triggeredBy,
                budgetMaxPages,
            };

            for (const field of allowedOptional) {
                if (optionalFields[field] !== undefined) {
                    data[field] = optionalFields[field];
                }
            }

            const cycle = await prisma.crawlCycle.create({
                data: data as any,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            return ResponseUtil.success(res, cycle, 201);
        }
        catch (error) {
            logger.error('Create crawl cycle error', { error, sourceId });
            return ResponseUtil.error(res, 'Failed to create crawl cycle', 500);
        }
    }

    /**
     * GET /sources/:sourceId/cycles
     * Get crawl cycles for a specific source.
     */
    static async getCrawlCyclesBySource(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { sourceId } = req.params;
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const status = req.query.status as string | undefined;

        try {
            const where: Record<string, any> = { sourceId };
            if (status) where.status = status;

            const cycles = await prisma.crawlCycle.findMany({
                where,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
                orderBy: { startedAt: 'desc' },
                take: limit,
            });

            return ResponseUtil.success(res, cycles);
        }
        catch (error) {
            logger.error('Get crawl cycles by source error', {
                error,
                sourceId,
            });
            return ResponseUtil.error(res, 'Failed to fetch crawl cycles', 500);
        }
    }

    /**
     * GET /url-registry/lookup?url=<encoded_url>
     * Look up a URL registry entry by its URL string.
     */
    static async lookupUrlByUrl(req: ServiceAuthRequest, res: Response) {
        const url = req.query.url as string | undefined;

        if (!url) {
            return ResponseUtil.error(
                res,
                'url query parameter is required',
                400,
            );
        }

        try {
            const entry = await prisma.urlRegistry.findUnique({
                where: { url },
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            if (!entry) {
                return ResponseUtil.error(
                    res,
                    'URL not found in registry',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, entry);
        }
        catch (error) {
            logger.error('Lookup URL error', { error, url });
            return ResponseUtil.error(res, 'Failed to look up URL', 500);
        }
    }

    /**
     * POST /url-registry
     * Create a new URL registry entry with optional discovery context.
     */
    static async createUrlRegistryEntry(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { url, sourceId, urlType, renderMode, ...optionalFields } =
            req.body;

        if (!url || !sourceId) {
            return ResponseUtil.error(
                res,
                'url and sourceId are required',
                400,
            );
        }

        try {
            const parsed = new URL(url);
            const pathParts = parsed.pathname.split('/').filter(Boolean);

            const allowedOptional = [
                'discoveredFromId',
                'anchorText',
                'discoveryDepth',
                'discoveredInCycleId',
                'classifierConfidence',
                'contentDocumentId',
                'discoverySource',
            ];

            const data: Record<string, any> = {
                url,
                domain: parsed.hostname,
                pathParts,
                sourceId,
                urlType: urlType || 'UNKNOWN',
                renderMode: renderMode || 'HTTP',
            };

            for (const field of allowedOptional) {
                if (optionalFields[field] !== undefined) {
                    data[field] = optionalFields[field];
                }
            }

            const entry = await prisma.urlRegistry.create({
                data: data as any,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            return ResponseUtil.success(res, entry, 201);
        }
        catch (error) {
            logger.error('Create URL registry error', { error });
            return ResponseUtil.error(
                res,
                'Failed to create URL registry entry',
                500,
            );
        }
    }

    /**
     * GET /url-registry/:id
     * Get a single URL registry entry by ID.
     */
    static async getUrlRegistryEntry(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const entry = await prisma.urlRegistry.findUnique({
                where: { id },
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            if (!entry) {
                return ResponseUtil.error(
                    res,
                    'URL registry entry not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, entry);
        }
        catch (error) {
            logger.error('Get URL registry entry error', { error, id });
            return ResponseUtil.error(
                res,
                'Failed to fetch URL registry entry',
                500,
            );
        }
    }

    /**
     * GET /crawl-cycles (admin)
     * All crawl cycles with source info, filterable by sourceId and status.
     */
    static async getCrawlCycles(req: ServiceAuthRequest, res: Response) {
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const sourceId = req.query.sourceId as string | undefined;
        const status = req.query.status as string | undefined;

        try {
            const where: Record<string, any> = {};
            if (sourceId) where.sourceId = sourceId;
            if (status) where.status = status;

            const cycles = await prisma.crawlCycle.findMany({
                where,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
                orderBy: { startedAt: 'desc' },
                take: limit,
            });

            return ResponseUtil.success(res, cycles);
        }
        catch (error) {
            logger.error('Crawl cycles error', { error });
            return ResponseUtil.error(res, 'Failed to fetch crawl cycles', 500);
        }
    }

    /**
     * GET /url-registry (admin)
     * List URL registry entries (paginated, filterable).
     */
    static async getUrlRegistry(req: ServiceAuthRequest, res: Response) {
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const skip = (page - 1) * limit;
        const sourceId = req.query.sourceId as string | undefined;
        const domain = req.query.domain as string | undefined;
        const urlType = req.query.urlType as string | undefined;
        const search = req.query.search as string | undefined;

        try {
            const where: Record<string, any> = {};
            if (sourceId) where.sourceId = sourceId;
            if (domain)
                where.domain = { contains: domain, mode: 'insensitive' };
            if (urlType) where.urlType = urlType;
            if (search) {
                where.url = { contains: search, mode: 'insensitive' };
            }

            const [entries, total] = await Promise.all([
                prisma.urlRegistry.findMany({
                    where,
                    include: {
                        source: {
                            select: { id: true, name: true, domain: true },
                        },
                    },
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.urlRegistry.count({ where }),
            ]);

            return ResponseUtil.success(res, entries, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('URL registry error', { error });
            return ResponseUtil.error(res, 'Failed to fetch URL registry', 500);
        }
    }

    /**
     * PATCH /url-registry/:id
     * Update a URL registry entry (classification, staleness, status, crawl behavior).
     */
    static async updateUrlRegistryEntry(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;
        const allowedFields = [
            // Classification
            'urlType',
            'classifierConfidence',
            'contentDocumentId',
            // Staleness / change detection
            'lastCrawledAt',
            'lastContentHash',
            'lastModifiedHeader',
            'etag',
            'contentLengthBytes',
            // Status / overrides
            'status',
            'statusReason',
            'statusSetAt',
            'statusSetBy',
            // Crawl behavior
            'renderMode',
            'consecutiveFails',
            'lastFailReason',
            'lastHttpStatus',
            // Discovery context
            'discoveredFromId',
            'anchorText',
            'discoveryDepth',
            'discoveredInCycleId',
            'discoverySource',
        ];

        const data: Record<string, any> = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                data[field] = req.body[field];
            }
        }

        if (Object.keys(data).length === 0) {
            return ResponseUtil.error(res, 'No valid fields to update', 400);
        }

        try {
            const entry = await prisma.urlRegistry.update({
                where: { id },
                data,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            return ResponseUtil.success(res, entry);
        }
        catch (error) {
            logger.error('Update URL registry error', { error, id });
            return ResponseUtil.error(
                res,
                'Failed to update URL registry entry',
                500,
            );
        }
    }

    /**
     * PATCH /cycles/:id
     * Update a crawl cycle (stats, status, completion).
     */
    static async updateCrawlCycle(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const allowedFields = [
            'status',
            'endedAt',
            'durationMs',
            'pagesVisited',
            'pagesSkipped',
            'budgetExhausted',
            'navigationUrlsDiscovered',
            'contentUrlsDiscovered',
            'contentUrlsChanged',
            'contentUrlsUnchanged',
            'deterministicClassifierHits',
            'llmClassifierHits',
            'llmClassifierCostUsd',
            'httpFetches',
            'headlessEscalations',
            'downloadFailures',
            'metadataExtractionFailures',
            'botDetectionHits',
            'lowConfidenceClassifications',
            'rateLimitDelayTotalSeconds',
            'robotsTxtViolations',
            'failureReason',
            'errorLog',
            'crawlStrategy',
        ];

        const data: Record<string, any> = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                data[field] = req.body[field];
            }
        }

        if (Object.keys(data).length === 0) {
            return ResponseUtil.error(res, 'No valid fields to update', 400);
        }

        try {
            const cycle = await prisma.crawlCycle.update({
                where: { id },
                data,
                include: {
                    source: {
                        select: { id: true, name: true, domain: true },
                    },
                },
            });

            return ResponseUtil.success(res, cycle);
        }
        catch (error) {
            logger.error('Update crawl cycle error', { error, id });
            return ResponseUtil.error(res, 'Failed to update crawl cycle', 500);
        }
    }

    /**
     * PATCH /sources/:sourceId
     * Update a crawl source (adaptive tiering, suspension, config).
     */
    static async updateCrawlSource(req: ServiceAuthRequest, res: Response) {
        const { sourceId } = req.params;
        const allowedFields = [
            // Adaptive tiering state
            'cyclesWithoutChange',
            'lastChangeDetectedAt',
            'lastCrawlCycleAt',
            // Status
            'suspended',
            'suspendedReason',
            // Config overrides
            'crawlTier',
            'rateLimitRps',
            'crawlDelaySeconds',
            'maxNewPagesPerCycle',
            'defaultRenderMode',
            'userAgentPool',
            // Scope
            'seedUrls',
            'allowedPathPatterns',
            'deniedPathPatterns',
            // Feeds
            'feedUrls',
            'sitemapUrl',
            // Sitemap reliability state
            'sitemapNotAvailable',
            'sitemapNotAvailableSetAt',
            'sitemapCoverageRatio',
            'sitemapLastmodReliable',
        ];

        const data: Record<string, any> = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                data[field] = req.body[field];
            }
        }

        if (Object.keys(data).length === 0) {
            return ResponseUtil.error(res, 'No valid fields to update', 400);
        }

        try {
            const source = await prisma.crawlSource.update({
                where: { id: sourceId },
                data,
                include: {
                    _count: {
                        select: { urls: true, cycles: true },
                    },
                },
            });

            return ResponseUtil.success(res, source);
        }
        catch (error) {
            logger.error('Update crawl source error', { error, sourceId });
            return ResponseUtil.error(
                res,
                'Failed to update crawl source',
                500,
            );
        }
    }

    /**
     * DELETE /url-registry/:id
     * Delete a URL registry entry.
     */
    static async deleteUrlRegistryEntry(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;

        try {
            await prisma.urlRegistry.delete({ where: { id } });
            return ResponseUtil.success(res, {
                message: 'URL registry entry deleted',
            });
        }
        catch (error) {
            logger.error('Delete URL registry error', { error, id });
            return ResponseUtil.error(
                res,
                'Failed to delete URL registry entry',
                500,
            );
        }
    }
}
