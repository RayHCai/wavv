-- =============================================================================
-- Workspace Personal Redesign Migration
-- =============================================================================
-- Workspaces become personal filing shortcuts (owned by exactly one user).
-- Projects are org-level entities. A new join table (workspace_projects) links
-- projects into workspaces as bookmarks.
-- =============================================================================

-- 1. Create the new workspace_projects join table
CREATE TABLE "workspace_projects" (
    "id" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_projects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "workspace_projects_workspaceId_projectId_key"
    ON "workspace_projects"("workspaceId", "projectId");
CREATE INDEX "workspace_projects_workspaceId_idx"
    ON "workspace_projects"("workspaceId");
CREATE INDEX "workspace_projects_projectId_idx"
    ON "workspace_projects"("projectId");

-- 2. Add ownerId column to workspaces (nullable initially for backfill)
ALTER TABLE "workspaces" ADD COLUMN "ownerId" TEXT;

-- 3. Backfill ownerId from workspace_memberships (use OWNER role first, fall back to any member)
UPDATE "workspaces" w
SET "ownerId" = sub."userId"
FROM (
    SELECT DISTINCT ON (wm."workspaceId") wm."workspaceId", wm."userId"
    FROM "workspace_memberships" wm
    ORDER BY wm."workspaceId",
             CASE WHEN wm."role" = 'OWNER' THEN 0 ELSE 1 END,
             wm."createdAt" ASC
) sub
WHERE w."id" = sub."workspaceId";

-- 4. For any workspaces that still have NULL ownerId (orphaned — no memberships),
--    delete them since they are unusable without an owner.
DELETE FROM "workspaces" WHERE "ownerId" IS NULL;

-- 5. Make ownerId NOT NULL now that all rows are filled
ALTER TABLE "workspaces" ALTER COLUMN "ownerId" SET NOT NULL;

-- 6. Add index on ownerId
CREATE INDEX "workspaces_ownerId_idx" ON "workspaces"("ownerId");

-- 7. Backfill workspace_projects from existing projects.workspaceId
--    Each project that has a workspaceId becomes a bookmark in that workspace.
INSERT INTO "workspace_projects" ("id", "order", "workspaceId", "projectId", "createdAt")
SELECT
    gen_random_uuid()::text,
    p."order",
    p."workspaceId",
    p."id",
    NOW()
FROM "projects" p
WHERE p."workspaceId" IS NOT NULL;

-- 8. For shared workspaces (non-personal), create bookmarks in each member's personal workspace.
--    Members who are NOT the owner of a shared workspace should get bookmarks in their
--    personal workspace for each project that was in the shared workspace.
INSERT INTO "workspace_projects" ("id", "order", "workspaceId", "projectId", "createdAt")
SELECT
    gen_random_uuid()::text,
    p."order",
    pw."id" AS "workspaceId",
    p."id" AS "projectId",
    NOW()
FROM "workspace_memberships" wm
-- The shared workspace the member belongs to
JOIN "workspaces" sw ON sw."id" = wm."workspaceId" AND sw."isPersonal" = false
-- Projects in that shared workspace
JOIN "projects" p ON p."workspaceId" = sw."id"
-- The member's personal workspace
JOIN "workspaces" pw ON pw."ownerId" = wm."userId" AND pw."isPersonal" = true
-- Exclude the workspace owner (they already have the bookmark from step 7)
WHERE wm."userId" != sw."ownerId"
-- Avoid duplicates
ON CONFLICT ("workspaceId", "projectId") DO NOTHING;

-- 9. Drop the workspaceId FK and column from projects
ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_workspaceId_fkey";
DROP INDEX IF EXISTS "projects_workspaceId_idx";
DROP INDEX IF EXISTS "projects_workspaceId_slug_key";
ALTER TABLE "projects" DROP COLUMN "workspaceId";

-- 10. Add unique constraint on (organizationId, slug) for projects
--     First clear duplicate slugs — set to NULL for any that collide at org level
UPDATE "projects" p1
SET "slug" = NULL
WHERE EXISTS (
    SELECT 1 FROM "projects" p2
    WHERE p2."organizationId" = p1."organizationId"
      AND p2."slug" = p1."slug"
      AND p2."id" < p1."id"
);
CREATE UNIQUE INDEX "projects_organizationId_slug_key"
    ON "projects"("organizationId", "slug");

-- 11. Drop workspace slug and its unique constraint
DROP INDEX IF EXISTS "workspaces_organizationId_slug_key";
ALTER TABLE "workspaces" DROP COLUMN IF EXISTS "slug";

-- 12. Drop workspaceId from access_links
ALTER TABLE "access_links" DROP CONSTRAINT IF EXISTS "access_links_workspaceId_fkey";
DROP INDEX IF EXISTS "access_links_workspaceId_idx";
ALTER TABLE "access_links" DROP COLUMN IF EXISTS "workspaceId";

-- 13. Drop workspace_memberships table
DROP TABLE "workspace_memberships";

-- 14. Add foreign keys for new relations
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "workspace_projects" ADD CONSTRAINT "workspace_projects_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "workspace_projects" ADD CONSTRAINT "workspace_projects_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
