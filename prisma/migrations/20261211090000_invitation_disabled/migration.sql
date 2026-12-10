-- CreateEnum
CREATE TYPE "InvitationDisabledReason" AS ENUM ('ADMIN', 'ACCOUNT_SUSPENDED');

-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN     "disabledAt" TIMESTAMP(3),
ADD COLUMN     "disabledById" TEXT,
ADD COLUMN     "disabledNote" TEXT,
ADD COLUMN     "disabledReason" "InvitationDisabledReason";

-- CreateIndex
CREATE INDEX "Invitation_status_updatedAt_idx" ON "Invitation"("status", "updatedAt");

