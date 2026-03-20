-- Fix cascade delete behavior on all foreign keys referencing User and Organization
-- This ensures that deleting a User or Organization cascades or nullifies properly

-- ═══════════════════════════════════════════════════════════════════════
-- Task.createdById -> User (Cascade: tasks belong to their creator)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_createdById_fkey";
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- TaskComment.resolvedById -> User (SetNull: keep comment, clear resolver)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "task_comments" DROP CONSTRAINT IF EXISTS "task_comments_resolvedById_fkey";
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_resolvedById_fkey"
    FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- Section.createdById -> User (Cascade: sections belong to creator)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "sections" DROP CONSTRAINT IF EXISTS "sections_createdById_fkey";
ALTER TABLE "sections" ADD CONSTRAINT "sections_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- Project.createdById -> User (Cascade: projects belong to creator)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_createdById_fkey";
ALTER TABLE "projects" ADD CONSTRAINT "projects_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- ChatConversation.createdById -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "chat_conversations" DROP CONSTRAINT IF EXISTS "chat_conversations_createdById_fkey";
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- ChatConversation.organizationId -> Organization (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "chat_conversations" DROP CONSTRAINT IF EXISTS "chat_conversations_organizationId_fkey";
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- ChatMessage.createdById -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "chat_messages" DROP CONSTRAINT IF EXISTS "chat_messages_createdById_fkey";
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- Document.createdById -> User (SetNull: keep document, clear uploader)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_createdById_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- Document.sharepointSiteId -> SelectedSharePointSite (SetNull)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_sharepointSiteId_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_sharepointSiteId_fkey"
    FOREIGN KEY ("sharepointSiteId") REFERENCES "selected_sharepoint_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- Action.userId -> User (Cascade: audit trail belongs to user)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "actions" DROP CONSTRAINT IF EXISTS "actions_userId_fkey";
ALTER TABLE "actions" ADD CONSTRAINT "actions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- AgentTask.createdById -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "agent_tasks" DROP CONSTRAINT IF EXISTS "agent_tasks_createdById_fkey";
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- ApprovalAction.userId -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "approval_actions" DROP CONSTRAINT IF EXISTS "approval_actions_userId_fkey";
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- GuestRequest.requestedById -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "guest_requests" DROP CONSTRAINT IF EXISTS "guest_requests_requestedById_fkey";
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_requestedById_fkey"
    FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- GuestRequest.reviewedById -> User (SetNull: keep request, clear reviewer)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "guest_requests" DROP CONSTRAINT IF EXISTS "guest_requests_reviewedById_fkey";
ALTER TABLE "guest_requests" ADD CONSTRAINT "guest_requests_reviewedById_fkey"
    FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- WorkspaceMembership.userId -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "workspace_memberships" DROP CONSTRAINT IF EXISTS "workspace_memberships_userId_fkey";
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- ProjectMembership.userId -> User (Cascade)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "project_memberships" DROP CONSTRAINT IF EXISTS "project_memberships_userId_fkey";
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════════
-- AccessLink.usedById -> User (SetNull: keep link, clear user ref)
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "access_links" DROP CONSTRAINT IF EXISTS "access_links_usedById_fkey";
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_usedById_fkey"
    FOREIGN KEY ("usedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
