-- DropForeignKey
ALTER TABLE "workspace_memberships" DROP CONSTRAINT IF EXISTS "workspace_memberships_userId_fkey";
ALTER TABLE "workspace_memberships" DROP CONSTRAINT IF EXISTS "workspace_memberships_workspaceId_fkey";

-- DropIndex
DROP INDEX IF EXISTS "workspace_memberships_workspaceId_idx";
DROP INDEX IF EXISTS "workspace_memberships_userId_idx";
DROP INDEX IF EXISTS "workspace_memberships_userId_workspaceId_key";

-- DropTable
DROP TABLE IF EXISTS "workspace_memberships";
