-- AlterTable: add shell limit columns to organizations
ALTER TABLE "organizations" ADD COLUMN "userLimit" INTEGER;
ALTER TABLE "organizations" ADD COLUMN "documentLimit" INTEGER;
ALTER TABLE "organizations" ADD COLUMN "chatLimit" INTEGER;
