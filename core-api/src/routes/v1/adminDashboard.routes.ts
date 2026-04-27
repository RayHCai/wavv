import { Router, Response, NextFunction } from 'express';
import {
    adminDashboardLogin,
    requireAdminDashboard,
} from '@/middleware/adminDashboard';
import { AdminController } from '@/controllers/admin.controller';

import { SuperAdminController } from '@/controllers/superAdmin.controller';
import { DocumentController } from '@/controllers/document.controller';
import { OrganizationController } from '@/controllers/organization.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import { ActionController } from '@/controllers/action.controller';
import { CrawlerController } from '@/controllers/crawler.controller';
import { ServiceAuthRequest } from '@/types';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

const guard = requireAdminDashboard();

/**
 * Alias req.params.organizationId → req.params.id
 * for controllers that read `req.params.id` as the org identifier.
 */
function aliasOrgId(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
) {
    if (req.params.organizationId && !req.params.id) {
        req.params.id = req.params.organizationId;
    }
    next();
}

// ── Auth ─────────────────────────────────────────────────────────────
router.post('/login', asyncHandler(adminDashboardLogin));

// ── Stats ────────────────────────────────────────────────────────────
router.get('/stats', guard, asyncHandler(AdminController.getExtendedStats));

// ── Organization CRUD ────────────────────────────────────────────────
router.get(
    '/organizations',
    guard,
    asyncHandler(SuperAdminController.listOrganizations),
);
router.get(
    '/organizations/:organizationId',
    guard,
    asyncHandler(SuperAdminController.getOrganizationDetail),
);
router.post(
    '/organizations',
    guard,
    asyncHandler(SuperAdminController.createOrganization),
);
router.patch(
    '/organizations/:organizationId',
    guard,
    aliasOrgId,
    asyncHandler(OrganizationController.renameOrganization),
);
router.delete(
    '/organizations/:organizationId',
    guard,
    aliasOrgId,
    asyncHandler(OrganizationController.deleteOrganization),
);

// ── Per-org Documents ────────────────────────────────────────────────
router.get(
    '/organizations/:organizationId/documents',
    guard,
    asyncHandler(DocumentController.getOrganizationDocuments),
);
router.post(
    '/organizations/:organizationId/documents/:id/re-embed',
    guard,
    asyncHandler(DocumentController.reEmbedDocument),
);
router.post(
    '/organizations/:organizationId/documents/:id/re-process',
    guard,
    asyncHandler(DocumentController.reProcessDocument),
);
router.delete(
    '/organizations/:organizationId/documents/:id',
    guard,
    asyncHandler(AdminController.deleteDocument),
);
router.patch(
    '/organizations/:organizationId/documents/:id',
    guard,
    asyncHandler(AdminController.renameDocument),
);

// ── Per-org Users ────────────────────────────────────────────────────
router.get(
    '/organizations/:organizationId/members',
    guard,
    aliasOrgId,
    asyncHandler(OrganizationController.getMembers),
);
router.delete(
    '/organizations/:organizationId/members/:userId',
    guard,
    aliasOrgId,
    asyncHandler(OrganizationController.removeUser),
);
router.patch(
    '/organizations/:organizationId/members/:userId',
    guard,
    aliasOrgId,
    asyncHandler(OrganizationController.updateMemberRole),
);

// ── Per-org Access Links (Invitations) ───────────────────────────────
router.get(
    '/organizations/:organizationId/access-links',
    guard,
    asyncHandler(AccessLinkController.listOrganizationAccessLinks),
);
router.post(
    '/organizations/:organizationId/access-links',
    guard,
    asyncHandler(AccessLinkController.createMemberAccessLink),
);
router.delete(
    '/organizations/:organizationId/access-links/:linkId',
    guard,
    asyncHandler(AccessLinkController.archiveMemberAccessLink),
);

// ── Per-org PM Re-embed ─────────────────────────────────────────────
router.post(
    '/organizations/:organizationId/re-embed-pm',
    guard,
    asyncHandler(SuperAdminController.reEmbedPmEntities),
);

// ── Per-org Agent Tasks & Chats ──────────────────────────────────────
router.get(
    '/organizations/:organizationId/agent-tasks',
    guard,
    asyncHandler(AdminController.getOrgAgentTasks),
);
router.get(
    '/organizations/:organizationId/chats',
    guard,
    asyncHandler(AdminController.getOrgChats),
);

// ── Service Jobs (system-wide) ───────────────────────────────────────
router.get(
    '/service-jobs',
    guard,
    asyncHandler(AdminController.getAllServiceJobs),
);

// ── WAVV Documents ───────────────────────────────────────────────────
router.get(
    '/wavv-documents',
    guard,
    asyncHandler(AdminController.getWavvOwnedDocuments),
);
router.post(
    '/wavv-documents/:id/re-embed',
    guard,
    asyncHandler(DocumentController.reEmbedDocument),
);
router.post(
    '/wavv-documents/:id/re-process',
    guard,
    asyncHandler(DocumentController.reProcessDocument),
);
router.delete(
    '/wavv-documents/:id',
    guard,
    asyncHandler(AdminController.deleteDocument),
);
router.patch(
    '/wavv-documents/:id',
    guard,
    asyncHandler(AdminController.renameDocument),
);

// ── Idempotency Tokens ──────────────────────────────────────────────
router.get(
    '/idempotency-tokens',
    guard,
    asyncHandler(AdminController.getIdempotencyTokens),
);

// ── Action History ──────────────────────────────────────────────────
router.get(
    '/organizations/:organizationId/projects/:id/actions',
    guard,
    asyncHandler(ActionController.getProjectActions),
);
router.get(
    '/organizations/:organizationId/projects/:projectId/tasks/:taskId/actions',
    guard,
    asyncHandler(ActionController.getTaskActions),
);
router.get(
    '/organizations/:organizationId/workspaces/:id/actions',
    guard,
    asyncHandler(ActionController.getWorkspaceActions),
);

// ── Crawl Sources ─────────────────────────────────────────────────
router.get(
    '/crawl-sources',
    guard,
    asyncHandler(CrawlerController.getCrawlSources),
);

router.post(
    '/crawl-sources/:sourceId/trigger',
    guard,
    asyncHandler(AdminController.triggerCrawl),
);

router.post(
    '/crawl/trigger-all',
    guard,
    asyncHandler(AdminController.triggerGeneralCrawl),
);

// ── Crawl Cycles ──────────────────────────────────────────────────
router.get(
    '/crawl-cycles',
    guard,
    asyncHandler(CrawlerController.getCrawlCycles),
);

// ── URL Registry ──────────────────────────────────────────────────
router.get(
    '/url-registry',
    guard,
    asyncHandler(CrawlerController.getUrlRegistry),
);
router.post(
    '/url-registry',
    guard,
    asyncHandler(CrawlerController.createUrlRegistryEntry),
);
router.patch(
    '/url-registry/:id',
    guard,
    asyncHandler(CrawlerController.updateUrlRegistryEntry),
);
router.delete(
    '/url-registry/:id',
    guard,
    asyncHandler(CrawlerController.deleteUrlRegistryEntry),
);

export default router;
