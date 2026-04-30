/**
 * Barrel export — all existing `import { ... } from '@/lib/api'` imports
 * continue to resolve here without any consumer changes.
 */

// Core types and utilities
export {
    apiRequest,
    buildQs,
    workspaceUrlSegment,
    getOwnerDisplayName,
    API_BASE_URL,
    SSE_API_URL,
} from './core';

export type {
    User,
    OrganizationRole,
    MembershipRole,
    Organization,
    OrganizationDetails,
    MeResponse,
    Workspace,
    Project,
    DocumentSource,
    Document,
    ApprovalStatus,
    ApprovalRole,
    DataType,
    ApprovalChainEntry,
    ApprovalWorkflowStep,
    Section,
    CustomFieldValue,
    CustomField,
    TaskCommentReaction,
    Comment,
    Task,
    OrganizationMember,
    PaginatedMembersResponse,
    PaginationMeta,
    ProjectMember,
    AccessLink,
    AccessLinkListItem,
    ApiResponse,
    SidebarProject,
    SidebarWorkspace,
    SidebarProjectItem,
    SidebarWorkspaceItem,
    SidebarItem,
} from './core';

// Users / Org / Auth
export {
    userApi,
    organizationApi,
    sharepointApi,
    signupRequestApi,
    accessLinkApi,
    brandingApi,
    guestRequestApi,
} from './users';
export type { GuestRequest } from './users';

// Workspaces
export { workspaceApi } from './workspaces';

// Sidebar
export { sidebarApi } from './sidebar';

// Projects / Custom Fields / Sections / Approvals
export {
    projectApi,
    customFieldApi,
    sectionApi,
    approvalApi,
} from './projects';

// Tasks / Comments
export { taskApi, taskCommentApi } from './tasks';

// Documents / Jobs / Tax Library
export { documentsApi, documentApi, taxLibraryApi, jobsApi } from './documents';
export type {
    OrganizationDocument,
    PaginatedDocumentsResponse,
    DocumentListParams,
    DocumentDetail,
    DocumentSearchResult,
    ServiceJobStatus,
    ServiceJob,
    TaxLibraryDocument,
} from './documents';

// Chat / Agent Tasks / Dashboard
export { chatApi, agentTaskApi, dashboardApi } from './chat';
export type {
    Citation,
    AgentTask,
    ChatAgentTask,
    ChatConversation,
    ChatTurnContext,
    DashboardTask,
} from './chat';

// Admin
export { adminDashboardApi } from './admin';
export type {
    AdminDocument,
    AdminDashboardStats,
    AdminDashboardOrg,
    AdminDashboardOrgDetail,
    AdminDashboardServiceJob,
    AdminDashboardCrawlSource,
    AdminDashboardCrawlCycle,
    AdminDashboardOrgMember,
    AdminDashboardAccessLink,
    AdminDashboardAgentTask,
    AdminDashboardChat,
    AdminDashboardUrlRegistryEntry,
    AdminDashboardIdempotencyToken,
} from './admin';
