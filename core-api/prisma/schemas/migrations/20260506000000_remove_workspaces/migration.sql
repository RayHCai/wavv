-- Drop workspace_projects first (it holds FKs to both workspaces and projects)
DROP TABLE IF EXISTS "workspace_projects";

-- Drop workspaces (workspace_memberships was already dropped in 20260429000000)
DROP TABLE IF EXISTS "workspaces";

-- Add per-user sidebar ordering to project_memberships
ALTER TABLE "project_memberships"
    ADD COLUMN IF NOT EXISTS "order" INTEGER NOT NULL DEFAULT 0;
