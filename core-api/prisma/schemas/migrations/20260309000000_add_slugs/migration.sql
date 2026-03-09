-- AlterTable: add slug to workspaces
ALTER TABLE "workspaces" ADD COLUMN "slug" TEXT;

-- AlterTable: add slug to projects
ALTER TABLE "projects" ADD COLUMN "slug" TEXT;

-- AlterTable: add slug to tasks
ALTER TABLE "tasks" ADD COLUMN "slug" TEXT;

-- CreateIndex: unique (organizationId, slug) on workspaces (nullable-safe: NULLs don't violate unique)
CREATE UNIQUE INDEX "workspaces_organizationId_slug_key" ON "workspaces"("organizationId", "slug");

-- CreateIndex: unique (workspaceId, slug) on projects
CREATE UNIQUE INDEX "projects_workspaceId_slug_key" ON "projects"("workspaceId", "slug");

-- CreateIndex: unique (projectId, slug) on tasks
CREATE UNIQUE INDEX "tasks_projectId_slug_key" ON "tasks"("projectId", "slug");
