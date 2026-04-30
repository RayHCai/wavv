import { Router } from 'express';

import healthRoutes from './health.routes';
import documentRoutes from './document.routes';
import userRoutes from './user.routes';
import organizationRoutes from './organization.routes';
import internalAuthRoutes from './internal-auth.routes';
import internalRoutes from './internal.routes';
import sharepointRoutes from './sharepoint.routes';
import workspaceRoutes from './workspace.routes';
import projectRoutes from './project.routes';
import taskRoutes from './task.routes';
import taskCommentRoutes from './task-comment.routes';
import sectionRoutes from './section.routes';
import chatRoutes from './chat.routes';
import retrievalRoutes from './retrieval.routes';
import accessLinkRoutes from './access-link.routes';
import dashboardRoutes from './dashboard.routes';
import serviceJobRoutes from './service-job.routes';
import signupRequestRoutes from './signup-request.routes';
import taxLibraryDocumentRoutes from './tax-library-document.routes';
import agentTaskRoutes from './agent-task.routes';
import guestRequestRoutes from './guest-request.routes';
import adminDashboardRoutes from './adminDashboard.routes';
import sidebarRoutes from './sidebar.routes';
import crawlerRoutes from './crawler.routes';
import entityAliasRoutes from './entity-alias.routes';
import pmSearchRoutes from './pm-search.routes';

const router = Router();

// Health check routes (no /v1 prefix needed as they're at root)
router.use('/', healthRoutes);

// API v1 routes
router.use('/documents', documentRoutes);
router.use('/users', userRoutes);
router.use('/organizations', organizationRoutes);
router.use('/sharepoint', sharepointRoutes);
router.use('/sidebar', sidebarRoutes);
router.use('/workspaces', workspaceRoutes);
router.use('/projects', projectRoutes);
router.use('/projects', taskRoutes);
router.use('/projects', taskCommentRoutes);
router.use('/projects', sectionRoutes);
router.use('/chats', chatRoutes);
router.use('/retrieve', retrievalRoutes);
router.use('/access-links', accessLinkRoutes);
router.use('/agent-tasks', agentTaskRoutes);
router.use('/guest-requests', guestRequestRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/jobs', serviceJobRoutes);
router.use('/signup-requests', signupRequestRoutes);
router.use('/tax-library-documents', taxLibraryDocumentRoutes);
router.use('/admin-dashboard', adminDashboardRoutes);
router.use('/entity-aliases', entityAliasRoutes);
router.use('/pm', pmSearchRoutes);

// Internal service routes (require SERVICE_SECRET authentication)
router.use('/internal/auth', internalAuthRoutes);
router.use('/internal/crawler', crawlerRoutes);
router.use('/internal', internalRoutes);

export default router;
