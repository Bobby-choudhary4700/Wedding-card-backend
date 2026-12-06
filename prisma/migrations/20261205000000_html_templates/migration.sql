-- Phase 9: designs are HTML pages stored in the database (no more React componentKey), with uploaded assets.
-- DropIndex
DROP INDEX "Template_componentKey_key";

-- AlterTable
ALTER TABLE "Template" DROP COLUMN "componentKey",
ADD COLUMN     "html" TEXT NOT NULL DEFAULT '';

-- Existing designs get their HTML from the next `pnpm db:seed`.
ALTER TABLE "Template" ALTER COLUMN "html" DROP DEFAULT;

-- CreateTable
CREATE TABLE "TemplateAsset" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TemplateAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TemplateAsset_key_key" ON "TemplateAsset"("key");

-- CreateIndex
CREATE UNIQUE INDEX "TemplateAsset_templateId_name_key" ON "TemplateAsset"("templateId", "name");

-- AddForeignKey
ALTER TABLE "TemplateAsset" ADD CONSTRAINT "TemplateAsset_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

