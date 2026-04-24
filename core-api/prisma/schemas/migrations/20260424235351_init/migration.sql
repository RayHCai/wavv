-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('CREATED', 'UPDATED', 'DELETED', 'ARCHIVED', 'RESOLVED', 'MEMBER_ADDED', 'MEMBER_REMOVED', 'MEMBER_ROLE_CHANGED', 'PROJECT_LOCKED', 'PROJECT_UNLOCKED');

-- CreateEnum
CREATE TYPE "ActionEntityType" AS ENUM ('TASK', 'PROJECT', 'WORKSPACE', 'COMMENT', 'CUSTOM_FIELD', 'ORGANIZATION');

-- CreateEnum
CREATE TYPE "AgentTaskStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "AgentTaskEventType" AS ENUM ('THINKING', 'REASONING', 'CONTENT_DELTA', 'TOOL_USE', 'TOOL_RESULT', 'HIL_REQUEST', 'HIL_RESPONSE', 'DONE', 'ERROR', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('IN_PREPARATION', 'IN_REVIEW', 'COMPLETED');

-- CreateEnum
CREATE TYPE "WorkflowStepType" AS ENUM ('PREPARER', 'REVIEWER');

-- CreateEnum
CREATE TYPE "ApprovalActionType" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'EMBEDDING', 'READY', 'FAILED', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "DocumentSource" AS ENUM ('SHAREPOINT', 'TAX_LIBRARY', 'USER_UPLOAD', 'WAVV', 'AGENT');

-- CreateEnum
CREATE TYPE "DocumentOwnerType" AS ENUM ('USER', 'WAVV');

-- CreateEnum
CREATE TYPE "GuestRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ServiceJobStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "DocumentStatusPhase" AS ENUM ('UPLOADING', 'PROCESSING', 'EMBEDDING');

-- CreateEnum
CREATE TYPE "DataType" AS ENUM ('STRING', 'NUMBER', 'TASK', 'USER', 'DATE', 'DOCUMENT', 'CUSTOM');

-- CreateEnum
CREATE TYPE "UrlType" AS ENUM ('NAVIGATION', 'CONTENT', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "UrlStatus" AS ENUM ('ACTIVE', 'DEAD', 'DO_NOT_CRAWL');

-- CreateEnum
CREATE TYPE "CrawlTier" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'AD_HOC');

-- CreateEnum
CREATE TYPE "RenderMode" AS ENUM ('HTTP', 'HEADLESS');

-- CreateEnum
CREATE TYPE "CrawlCycleStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DiscoverySource" AS ENUM ('SITEMAP', 'FEED', 'BFS', 'MANUAL');

-- CreateEnum
CREATE TYPE "CrawlStrategy" AS ENUM ('SITEMAP_FEED', 'BFS', 'HYBRID', 'FEED_ONLY');

-- CreateEnum
CREATE TYPE "OrganizationRole" AS ENUM ('ADMIN', 'MEMBER', 'GUEST');

-- CreateEnum
CREATE TYPE "MembershipRole" AS ENUM ('OWNER', 'MEMBER', 'GUEST');

-- CreateEnum
CREATE TYPE "AccessLinkType" AS ENUM ('GUEST', 'MEMBER');

-- CreateTable
CREATE TABLE "actions" (
    "id" TEXT NOT NULL,
    "type" "ActionType" NOT NULL,
    "entityType" "ActionEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "userId" TEXT,
    "actorLabel" TEXT,
    "organizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tasks" (
    "id" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',
    "status" "AgentTaskStatus" NOT NULL DEFAULT 'PENDING',
    "scopedToken" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "conversationId" TEXT,
    "previousTaskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_task_events" (
    "id" TEXT NOT NULL,
    "agentTaskId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" "AgentTaskEventType" NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_task_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_task_responses" (
    "id" TEXT NOT NULL,
    "agentTaskId" TEXT NOT NULL,
    "reasoningSteps" JSONB,
    "output" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_task_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_workflow_steps" (
    "id" TEXT NOT NULL,
    "type" "WorkflowStepType" NOT NULL,
    "order" INTEGER NOT NULL,
    "customFieldId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_workflow_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_actions" (
    "id" TEXT NOT NULL,
    "action" "ApprovalActionType" NOT NULL,
    "comment" TEXT,
    "taskId" TEXT NOT NULL,
    "stepId" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_conversations" (
    "id" TEXT NOT NULL,
    "title" TEXT,
    "createdById" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "citations" (
    "id" TEXT NOT NULL,
    "agentTaskId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "chunkId" TEXT NOT NULL,
    "documentId" TEXT,
    "documentName" TEXT,
    "pageNumber" INTEGER,
    "snippet" TEXT,
    "score" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "citations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "filesize" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "s3Key" TEXT,
    "organizationId" TEXT,
    "createdById" TEXT,
    "ownerType" "DocumentOwnerType" NOT NULL DEFAULT 'USER',
    "version" INTEGER NOT NULL DEFAULT 1,
    "versionGroupId" TEXT NOT NULL,
    "previousVersionId" TEXT,
    "sharepointSiteId" TEXT,
    "source" "DocumentSource" NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADING',
    "ocrS3Key" TEXT,
    "metadata" JSONB,
    "agentTaskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "selected_sharepoint_sites" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "siteName" TEXT NOT NULL,
    "webUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "selected_sharepoint_sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entity_aliases" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "aliasType" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entity_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guest_requests" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "status" "GuestRequestStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "expiresAt" TIMESTAMP(3),
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guest_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_tokens" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "result" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sections" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "color" TEXT,
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_jobs" (
    "id" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "ServiceJobStatus" NOT NULL DEFAULT 'PENDING',
    "triggeredBy" TEXT NOT NULL,
    "documentStatusPhase" "DocumentStatusPhase",
    "parentJobId" TEXT,
    "organizationId" TEXT,
    "documentId" TEXT,
    "sharepointSiteId" TEXT,
    "failureReason" TEXT,
    "failureMessage" TEXT,
    "failureDetails" JSONB,
    "failedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT,
    "description" TEXT,
    "sectionId" TEXT,
    "taskNumber" INTEGER,
    "order" INTEGER NOT NULL DEFAULT 0,
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "approvalStatus" "ApprovalStatus",
    "currentStepIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3),

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_comments" (
    "id" TEXT NOT NULL,
    "parentTaskId" TEXT NOT NULL,
    "parentCommentId" TEXT,
    "comment" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolvedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_comment_reactions" (
    "id" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_comment_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_watchers" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_watchers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_fields" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "defaultValue" TEXT,
    "dataType" "DataType" NOT NULL,
    "customOptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "color" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "multiple" BOOLEAN NOT NULL DEFAULT false,
    "order" INTEGER NOT NULL DEFAULT 0,
    "width" INTEGER NOT NULL DEFAULT 150,
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_field_values" (
    "id" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "customFieldId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_field_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UrlRegistry" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "pathParts" TEXT[],
    "urlType" "UrlType" NOT NULL DEFAULT 'UNKNOWN',
    "sourceId" TEXT NOT NULL,
    "discoverySource" "DiscoverySource",
    "discoveredFromId" TEXT,
    "anchorText" TEXT,
    "discoveryDepth" INTEGER NOT NULL DEFAULT 0,
    "discoveredInCycleId" TEXT,
    "lastCrawledAt" TIMESTAMP(3),
    "lastContentHash" TEXT,
    "lastModifiedHeader" TEXT,
    "etag" TEXT,
    "contentLengthBytes" INTEGER,
    "status" "UrlStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "statusSetAt" TIMESTAMP(3),
    "statusSetBy" TEXT,
    "renderMode" "RenderMode" NOT NULL DEFAULT 'HTTP',
    "consecutiveFails" INTEGER NOT NULL DEFAULT 0,
    "lastFailReason" TEXT,
    "lastHttpStatus" INTEGER,
    "contentDocumentId" TEXT,
    "classifierConfidence" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UrlRegistry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrawlSource" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "seedUrls" TEXT[],
    "allowedPathPatterns" TEXT[],
    "deniedPathPatterns" TEXT[],
    "crawlTier" "CrawlTier" NOT NULL DEFAULT 'MONTHLY',
    "rateLimitRps" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "crawlDelaySeconds" INTEGER NOT NULL DEFAULT 2,
    "maxNewPagesPerCycle" INTEGER NOT NULL DEFAULT 500,
    "defaultRenderMode" "RenderMode" NOT NULL DEFAULT 'HTTP',
    "userAgentPool" TEXT[],
    "feedUrls" TEXT[],
    "sitemapUrl" TEXT,
    "sitemapNotAvailable" BOOLEAN NOT NULL DEFAULT false,
    "sitemapNotAvailableSetAt" TIMESTAMP(3),
    "sitemapCoverageRatio" DOUBLE PRECISION,
    "sitemapLastmodReliable" BOOLEAN,
    "cyclesWithoutChange" INTEGER NOT NULL DEFAULT 0,
    "lastChangeDetectedAt" TIMESTAMP(3),
    "lastCrawlCycleAt" TIMESTAMP(3),
    "suspended" BOOLEAN NOT NULL DEFAULT false,
    "suspendedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrawlSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrawlCycle" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "status" "CrawlCycleStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "triggeredBy" TEXT NOT NULL,
    "crawlStrategy" "CrawlStrategy",
    "budgetMaxPages" INTEGER NOT NULL,
    "pagesVisited" INTEGER NOT NULL DEFAULT 0,
    "pagesSkipped" INTEGER NOT NULL DEFAULT 0,
    "budgetExhausted" BOOLEAN NOT NULL DEFAULT false,
    "navigationUrlsDiscovered" INTEGER NOT NULL DEFAULT 0,
    "contentUrlsDiscovered" INTEGER NOT NULL DEFAULT 0,
    "contentUrlsChanged" INTEGER NOT NULL DEFAULT 0,
    "contentUrlsUnchanged" INTEGER NOT NULL DEFAULT 0,
    "deterministicClassifierHits" INTEGER NOT NULL DEFAULT 0,
    "llmClassifierHits" INTEGER NOT NULL DEFAULT 0,
    "llmClassifierCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "httpFetches" INTEGER NOT NULL DEFAULT 0,
    "headlessEscalations" INTEGER NOT NULL DEFAULT 0,
    "downloadFailures" INTEGER NOT NULL DEFAULT 0,
    "metadataExtractionFailures" INTEGER NOT NULL DEFAULT 0,
    "botDetectionHits" INTEGER NOT NULL DEFAULT 0,
    "lowConfidenceClassifications" INTEGER NOT NULL DEFAULT 0,
    "rateLimitDelayTotalSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "robotsTxtViolations" INTEGER NOT NULL DEFAULT 0,
    "failureReason" TEXT,
    "errorLog" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrawlCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "industry" TEXT,
    "size" TEXT,
    "description" TEXT,
    "logoS3Key" TEXT,
    "logoUrl" TEXT,
    "faviconS3Key" TEXT,
    "brandColor" TEXT,
    "accentColor" TEXT,
    "userLimit" INTEGER,
    "documentLimit" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "clerkId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT NOT NULL DEFAULT '',
    "lastName" TEXT NOT NULL DEFAULT '',
    "deletedAt" TIMESTAMP(3),
    "guestExpiresAt" TIMESTAMP(3),
    "organizationId" TEXT NOT NULL,
    "organizationRole" "OrganizationRole" NOT NULL DEFAULT 'MEMBER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_memberships" (
    "id" TEXT NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_links" (
    "id" TEXT NOT NULL,
    "type" "AccessLinkType" NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accessedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "usedById" TEXT,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT,

    CONSTRAINT "access_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "isPersonal" BOOLEAN NOT NULL DEFAULT false,
    "organizationId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT,
    "description" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedAt" TIMESTAMP(3),
    "nextTaskNumber" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_memberships" (
    "id" TEXT NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_projects" (
    "id" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_TaskLinkedFiles" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_TaskLinkedFiles_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_TaskCommentLinkedFiles" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_TaskCommentLinkedFiles_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "actions_entityType_entityId_idx" ON "actions"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "actions_userId_idx" ON "actions"("userId");

-- CreateIndex
CREATE INDEX "actions_organizationId_createdAt_idx" ON "actions"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "actions_createdAt_idx" ON "actions"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tasks_scopedToken_key" ON "agent_tasks"("scopedToken");

-- CreateIndex
CREATE INDEX "agent_tasks_organizationId_idx" ON "agent_tasks"("organizationId");

-- CreateIndex
CREATE INDEX "agent_tasks_createdById_idx" ON "agent_tasks"("createdById");

-- CreateIndex
CREATE INDEX "agent_tasks_status_idx" ON "agent_tasks"("status");

-- CreateIndex
CREATE INDEX "agent_tasks_conversationId_idx" ON "agent_tasks"("conversationId");

-- CreateIndex
CREATE INDEX "agent_tasks_previousTaskId_idx" ON "agent_tasks"("previousTaskId");

-- CreateIndex
CREATE INDEX "agent_task_events_agentTaskId_sequence_idx" ON "agent_task_events"("agentTaskId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "agent_task_events_agentTaskId_eventId_key" ON "agent_task_events"("agentTaskId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_task_events_agentTaskId_sequence_key" ON "agent_task_events"("agentTaskId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "agent_task_responses_agentTaskId_key" ON "agent_task_responses"("agentTaskId");

-- CreateIndex
CREATE INDEX "approval_workflow_steps_projectId_idx" ON "approval_workflow_steps"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "approval_workflow_steps_projectId_type_order_key" ON "approval_workflow_steps"("projectId", "type", "order");

-- CreateIndex
CREATE UNIQUE INDEX "approval_workflow_steps_projectId_customFieldId_key" ON "approval_workflow_steps"("projectId", "customFieldId");

-- CreateIndex
CREATE INDEX "approval_actions_taskId_idx" ON "approval_actions"("taskId");

-- CreateIndex
CREATE INDEX "approval_actions_stepId_idx" ON "approval_actions"("stepId");

-- CreateIndex
CREATE INDEX "approval_actions_userId_idx" ON "approval_actions"("userId");

-- CreateIndex
CREATE INDEX "chat_conversations_createdById_idx" ON "chat_conversations"("createdById");

-- CreateIndex
CREATE INDEX "chat_conversations_organizationId_idx" ON "chat_conversations"("organizationId");

-- CreateIndex
CREATE INDEX "citations_agentTaskId_idx" ON "citations"("agentTaskId");

-- CreateIndex
CREATE INDEX "citations_conversationId_idx" ON "citations"("conversationId");

-- CreateIndex
CREATE INDEX "citations_documentId_idx" ON "citations"("documentId");

-- CreateIndex
CREATE INDEX "citations_chunkId_idx" ON "citations"("chunkId");

-- CreateIndex
CREATE UNIQUE INDEX "documents_s3Key_key" ON "documents"("s3Key");

-- CreateIndex
CREATE UNIQUE INDEX "documents_previousVersionId_key" ON "documents"("previousVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "documents_agentTaskId_key" ON "documents"("agentTaskId");

-- CreateIndex
CREATE INDEX "documents_source_idx" ON "documents"("source");

-- CreateIndex
CREATE INDEX "documents_status_idx" ON "documents"("status");

-- CreateIndex
CREATE INDEX "documents_status_organizationId_idx" ON "documents"("status", "organizationId");

-- CreateIndex
CREATE INDEX "documents_deletedAt_idx" ON "documents"("deletedAt");

-- CreateIndex
CREATE INDEX "documents_createdById_idx" ON "documents"("createdById");

-- CreateIndex
CREATE INDEX "documents_organizationId_idx" ON "documents"("organizationId");

-- CreateIndex
CREATE INDEX "documents_createdAt_idx" ON "documents"("createdAt");

-- CreateIndex
CREATE INDEX "documents_sharepointSiteId_idx" ON "documents"("sharepointSiteId");

-- CreateIndex
CREATE INDEX "documents_versionGroupId_idx" ON "documents"("versionGroupId");

-- CreateIndex
CREATE INDEX "documents_ownerType_idx" ON "documents"("ownerType");

-- CreateIndex
CREATE INDEX "documents_organizationId_fileHash_idx" ON "documents"("organizationId", "fileHash");

-- CreateIndex
CREATE INDEX "documents_agentTaskId_idx" ON "documents"("agentTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "documents_versionGroupId_version_key" ON "documents"("versionGroupId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "selected_sharepoint_sites_siteId_key" ON "selected_sharepoint_sites"("siteId");

-- CreateIndex
CREATE INDEX "selected_sharepoint_sites_organizationId_idx" ON "selected_sharepoint_sites"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "selected_sharepoint_sites_organizationId_siteId_key" ON "selected_sharepoint_sites"("organizationId", "siteId");

-- CreateIndex
CREATE INDEX "entity_aliases_entityId_idx" ON "entity_aliases"("entityId");

-- CreateIndex
CREATE INDEX "entity_aliases_organizationId_idx" ON "entity_aliases"("organizationId");

-- CreateIndex
CREATE INDEX "entity_aliases_entityId_organizationId_idx" ON "entity_aliases"("entityId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "entity_aliases_alias_organizationId_aliasType_key" ON "entity_aliases"("alias", "organizationId", "aliasType");

-- CreateIndex
CREATE INDEX "guest_requests_organizationId_idx" ON "guest_requests"("organizationId");

-- CreateIndex
CREATE INDEX "guest_requests_projectId_idx" ON "guest_requests"("projectId");

-- CreateIndex
CREATE INDEX "guest_requests_status_idx" ON "guest_requests"("status");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_tokens_token_key" ON "idempotency_tokens"("token");

-- CreateIndex
CREATE INDEX "idempotency_tokens_token_operationType_idx" ON "idempotency_tokens"("token", "operationType");

-- CreateIndex
CREATE INDEX "idempotency_tokens_expiresAt_idx" ON "idempotency_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX "sections_projectId_idx" ON "sections"("projectId");

-- CreateIndex
CREATE INDEX "sections_projectId_order_idx" ON "sections"("projectId", "order");

-- CreateIndex
CREATE INDEX "service_jobs_organizationId_idx" ON "service_jobs"("organizationId");

-- CreateIndex
CREATE INDEX "service_jobs_parentJobId_idx" ON "service_jobs"("parentJobId");

-- CreateIndex
CREATE INDEX "service_jobs_documentId_idx" ON "service_jobs"("documentId");

-- CreateIndex
CREATE INDEX "service_jobs_sharepointSiteId_idx" ON "service_jobs"("sharepointSiteId");

-- CreateIndex
CREATE INDEX "service_jobs_status_idx" ON "service_jobs"("status");

-- CreateIndex
CREATE INDEX "service_jobs_createdAt_idx" ON "service_jobs"("createdAt");

-- CreateIndex
CREATE INDEX "service_jobs_documentStatusPhase_idx" ON "service_jobs"("documentStatusPhase");

-- CreateIndex
CREATE INDEX "service_jobs_organizationId_status_idx" ON "service_jobs"("organizationId", "status");

-- CreateIndex
CREATE INDEX "tasks_projectId_idx" ON "tasks"("projectId");

-- CreateIndex
CREATE INDEX "tasks_sectionId_idx" ON "tasks"("sectionId");

-- CreateIndex
CREATE INDEX "tasks_createdById_idx" ON "tasks"("createdById");

-- CreateIndex
CREATE INDEX "tasks_dueAt_idx" ON "tasks"("dueAt");

-- CreateIndex
CREATE INDEX "tasks_approvalStatus_idx" ON "tasks"("approvalStatus");

-- CreateIndex
CREATE INDEX "tasks_projectId_order_idx" ON "tasks"("projectId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "tasks_projectId_slug_key" ON "tasks"("projectId", "slug");

-- CreateIndex
CREATE INDEX "task_comments_parentTaskId_idx" ON "task_comments"("parentTaskId");

-- CreateIndex
CREATE INDEX "task_comments_parentCommentId_idx" ON "task_comments"("parentCommentId");

-- CreateIndex
CREATE INDEX "task_comments_createdById_idx" ON "task_comments"("createdById");

-- CreateIndex
CREATE INDEX "task_comments_createdAt_idx" ON "task_comments"("createdAt");

-- CreateIndex
CREATE INDEX "task_comments_resolved_idx" ON "task_comments"("resolved");

-- CreateIndex
CREATE INDEX "task_comment_reactions_commentId_idx" ON "task_comment_reactions"("commentId");

-- CreateIndex
CREATE INDEX "task_comment_reactions_userId_idx" ON "task_comment_reactions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "task_comment_reactions_commentId_userId_emoji_key" ON "task_comment_reactions"("commentId", "userId", "emoji");

-- CreateIndex
CREATE INDEX "task_watchers_taskId_idx" ON "task_watchers"("taskId");

-- CreateIndex
CREATE INDEX "task_watchers_userId_idx" ON "task_watchers"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "task_watchers_taskId_userId_key" ON "task_watchers"("taskId", "userId");

-- CreateIndex
CREATE INDEX "custom_fields_projectId_idx" ON "custom_fields"("projectId");

-- CreateIndex
CREATE INDEX "custom_fields_createdById_idx" ON "custom_fields"("createdById");

-- CreateIndex
CREATE INDEX "custom_fields_dataType_idx" ON "custom_fields"("dataType");

-- CreateIndex
CREATE INDEX "custom_fields_projectId_order_idx" ON "custom_fields"("projectId", "order");

-- CreateIndex
CREATE INDEX "custom_field_values_customFieldId_idx" ON "custom_field_values"("customFieldId");

-- CreateIndex
CREATE INDEX "custom_field_values_taskId_idx" ON "custom_field_values"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "custom_field_values_customFieldId_taskId_value_key" ON "custom_field_values"("customFieldId", "taskId", "value");

-- CreateIndex
CREATE UNIQUE INDEX "UrlRegistry_url_key" ON "UrlRegistry"("url");

-- CreateIndex
CREATE INDEX "UrlRegistry_domain_idx" ON "UrlRegistry"("domain");

-- CreateIndex
CREATE INDEX "UrlRegistry_sourceId_idx" ON "UrlRegistry"("sourceId");

-- CreateIndex
CREATE INDEX "UrlRegistry_urlType_idx" ON "UrlRegistry"("urlType");

-- CreateIndex
CREATE INDEX "UrlRegistry_status_idx" ON "UrlRegistry"("status");

-- CreateIndex
CREATE INDEX "UrlRegistry_lastCrawledAt_idx" ON "UrlRegistry"("lastCrawledAt");

-- CreateIndex
CREATE INDEX "UrlRegistry_urlType_status_lastCrawledAt_idx" ON "UrlRegistry"("urlType", "status", "lastCrawledAt");

-- CreateIndex
CREATE INDEX "UrlRegistry_domain_urlType_idx" ON "UrlRegistry"("domain", "urlType");

-- CreateIndex
CREATE INDEX "UrlRegistry_classifierConfidence_idx" ON "UrlRegistry"("classifierConfidence");

-- CreateIndex
CREATE UNIQUE INDEX "CrawlSource_domain_key" ON "CrawlSource"("domain");

-- CreateIndex
CREATE INDEX "CrawlCycle_sourceId_idx" ON "CrawlCycle"("sourceId");

-- CreateIndex
CREATE INDEX "CrawlCycle_status_idx" ON "CrawlCycle"("status");

-- CreateIndex
CREATE INDEX "CrawlCycle_startedAt_idx" ON "CrawlCycle"("startedAt");

-- CreateIndex
CREATE INDEX "CrawlCycle_sourceId_startedAt_idx" ON "CrawlCycle"("sourceId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_clerkId_key" ON "users"("clerkId");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_organizationId_idx" ON "users"("organizationId");

-- CreateIndex
CREATE INDEX "users_deletedAt_idx" ON "users"("deletedAt");

-- CreateIndex
CREATE INDEX "project_memberships_projectId_idx" ON "project_memberships"("projectId");

-- CreateIndex
CREATE INDEX "project_memberships_userId_idx" ON "project_memberships"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "project_memberships_userId_projectId_key" ON "project_memberships"("userId", "projectId");

-- CreateIndex
CREATE INDEX "access_links_createdById_idx" ON "access_links"("createdById");

-- CreateIndex
CREATE INDEX "access_links_projectId_idx" ON "access_links"("projectId");

-- CreateIndex
CREATE INDEX "access_links_organizationId_idx" ON "access_links"("organizationId");

-- CreateIndex
CREATE INDEX "access_links_email_idx" ON "access_links"("email");

-- CreateIndex
CREATE INDEX "workspaces_organizationId_idx" ON "workspaces"("organizationId");

-- CreateIndex
CREATE INDEX "workspaces_ownerId_idx" ON "workspaces"("ownerId");

-- CreateIndex
CREATE INDEX "projects_organizationId_idx" ON "projects"("organizationId");

-- CreateIndex
CREATE INDEX "projects_createdById_idx" ON "projects"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organizationId_slug_key" ON "projects"("organizationId", "slug");

-- CreateIndex
CREATE INDEX "workspace_memberships_workspaceId_idx" ON "workspace_memberships"("workspaceId");

-- CreateIndex
CREATE INDEX "workspace_memberships_userId_idx" ON "workspace_memberships"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_memberships_userId_workspaceId_key" ON "workspace_memberships"("userId", "workspaceId");

-- CreateIndex
CREATE INDEX "workspace_projects_workspaceId_idx" ON "workspace_projects"("workspaceId");

-- CreateIndex
CREATE INDEX "workspace_projects_projectId_idx" ON "workspace_projects"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_projects_workspaceId_projectId_key" ON "workspace_projects"("workspaceId", "projectId");

-- CreateIndex
CREATE INDEX "_TaskLinkedFiles_B_index" ON "_TaskLinkedFiles"("B");

-- CreateIndex
CREATE INDEX "_TaskCommentLinkedFiles_B_index" ON "_TaskCommentLinkedFiles"("B");

-- AddForeignKey
ALTER TABLE "actions" ADD CONSTRAINT "actions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "actions" ADD CONSTRAINT "actions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_previousTaskId_fkey" FOREIGN KEY ("previousTaskId") REFERENCES "agent_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_task_events" ADD CONSTRAINT "agent_task_events_agentTaskId_fkey" FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_task_responses" ADD CONSTRAINT "agent_task_responses_agentTaskId_fkey" FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_workflow_steps" ADD CONSTRAINT "approval_workflow_steps_customFieldId_fkey" FOREIGN KEY ("customFieldId") REFERENCES "custom_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_workflow_steps" ADD CONSTRAINT "approval_workflow_steps_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "approval_workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citations" ADD CONSTRAINT "citations_agentTaskId_fkey" FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citations" ADD CONSTRAINT "citations_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_sharepointSiteId_fkey" FOREIGN KEY ("sharepointSiteId") REFERENCES "selected_sharepoint_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_agentTaskId_fkey" FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "selected_sharepoint_sites" ADD CONSTRAINT "selected_sharepoint_sites_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sections" ADD CONSTRAINT "sections_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sections" ADD CONSTRAINT "sections_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_parentJobId_fkey" FOREIGN KEY ("parentJobId") REFERENCES "service_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_sharepointSiteId_fkey" FOREIGN KEY ("sharepointSiteId") REFERENCES "selected_sharepoint_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_parentCommentId_fkey" FOREIGN KEY ("parentCommentId") REFERENCES "task_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comment_reactions" ADD CONSTRAINT "task_comment_reactions_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "task_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comment_reactions" ADD CONSTRAINT "task_comment_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_watchers" ADD CONSTRAINT "task_watchers_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_watchers" ADD CONSTRAINT "task_watchers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_customFieldId_fkey" FOREIGN KEY ("customFieldId") REFERENCES "custom_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UrlRegistry" ADD CONSTRAINT "UrlRegistry_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "CrawlSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UrlRegistry" ADD CONSTRAINT "UrlRegistry_discoveredFromId_fkey" FOREIGN KEY ("discoveredFromId") REFERENCES "UrlRegistry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UrlRegistry" ADD CONSTRAINT "UrlRegistry_discoveredInCycleId_fkey" FOREIGN KEY ("discoveredInCycleId") REFERENCES "CrawlCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrawlCycle" ADD CONSTRAINT "CrawlCycle_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "CrawlSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_usedById_fkey" FOREIGN KEY ("usedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_projects" ADD CONSTRAINT "workspace_projects_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_projects" ADD CONSTRAINT "workspace_projects_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskLinkedFiles" ADD CONSTRAINT "_TaskLinkedFiles_A_fkey" FOREIGN KEY ("A") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskLinkedFiles" ADD CONSTRAINT "_TaskLinkedFiles_B_fkey" FOREIGN KEY ("B") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskCommentLinkedFiles" ADD CONSTRAINT "_TaskCommentLinkedFiles_A_fkey" FOREIGN KEY ("A") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskCommentLinkedFiles" ADD CONSTRAINT "_TaskCommentLinkedFiles_B_fkey" FOREIGN KEY ("B") REFERENCES "task_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
