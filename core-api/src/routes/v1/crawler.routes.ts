import { Router } from 'express';
import { CrawlerController } from '@/controllers/crawler.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * Internal crawler routes
 * Accessible by internal services using SERVICE_SECRET
 */

// ── Crawl sources ────────────────────────────────────────────────────
router.get(
    '/',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.getCrawlSources),
);

router.patch(
    '/sources/:sourceId',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.updateCrawlSource),
);

// ── Crawl cycles ─────────────────────────────────────────────────────
router.get(
    '/cycles',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.getCrawlCycles),
);

router.post(
    '/cycles',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.createCrawlCycle),
);

router.patch(
    '/cycles/:id',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.updateCrawlCycle),
);

router.get(
    '/sources/:sourceId/cycles',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.getCrawlCyclesBySource),
);

// ── URL registry ─────────────────────────────────────────────────────
router.get(
    '/url-registry/lookup',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.lookupUrlByUrl),
);

router.get(
    '/url-registry',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.getUrlRegistry),
);

router.post(
    '/url-registry',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.createUrlRegistryEntry),
);

router.get(
    '/url-registry/:id',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.getUrlRegistryEntry),
);

router.patch(
    '/url-registry/:id',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.updateUrlRegistryEntry),
);

router.delete(
    '/url-registry/:id',
    authenticate,
    requireAuth('service'),
    asyncHandler(CrawlerController.deleteUrlRegistryEntry),
);

export default router;
