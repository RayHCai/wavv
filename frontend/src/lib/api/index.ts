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
    WorkspaceProject,
    WorkspaceAccessType,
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
    TaskAttachment,
    Task,
    OrganizationMember,
    PaginatedMembersResponse,
    PaginationMeta,
    ProjectMember,
    AccessLink,
    AccessLinkListItem,
    ApiResponse,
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
export type { GuestRequestStatus, GuestRequest } from './users';

// Workspaces
export { workspaceApi } from './workspaces';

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
    OrganizationDocumentsResponse,
    PaginatedDocumentsResponse,
    DocumentListParams,
    DocumentDetail,
    DocumentSearchResult,
    ChunkDetail,
    ServiceJobStatus,
    DocumentStatusPhase,
    ServiceJobChild,
    ServiceJob,
    TaxLibraryDocument,
    TaxLibraryDocumentsResponse,
} from './documents';

// Chat / Agent Tasks / Dashboard
export { chatApi, agentTaskApi, dashboardApi } from './chat';
export type {
    Citation,
    AgentTaskStatus,
    AgentTaskResponse,
    AgentTask,
    ChatAgentTask,
    ChatConversation,
    CreateChatConversationResult,
    SendChatMessageResult,
    ChatTurnContext,
    RecentItem,
    DashboardTask,
    DashboardStats,
} from './chat';

// Admin
export { adminApi, adminDashboardApi } from './admin';
export type {
    AdminStats,
    AdminOrganization,
    AdminOrganizationDetail,
    AdminUser,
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
