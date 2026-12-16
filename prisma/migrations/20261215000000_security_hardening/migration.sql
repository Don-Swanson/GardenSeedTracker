-- Security hardening: session revocation, revocable impersonation sessions,
-- browser-bound signup metadata, user-linked admin notifications, and report snapshots.

-- AlterTable: User.sessionVersion
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: SignupData.nonceHash
ALTER TABLE "SignupData" ADD COLUMN "nonceHash" TEXT;

-- AlterTable: AdminNotificationSettings.userId
ALTER TABLE "AdminNotificationSettings" ADD COLUMN "userId" TEXT;
CREATE UNIQUE INDEX "AdminNotificationSettings_userId_key" ON "AdminNotificationSettings"("userId");

-- Backfill AdminNotificationSettings.userId from matching User emails
UPDATE "AdminNotificationSettings"
SET "userId" = (
    SELECT "User"."id"
    FROM "User"
    WHERE LOWER("User"."email") = LOWER("AdminNotificationSettings"."adminEmail")
    LIMIT 1
)
WHERE "userId" IS NULL;

-- AlterTable: SwapReport.snapshotText
ALTER TABLE "SwapReport" ADD COLUMN "snapshotText" TEXT;

-- CreateTable: ImpersonationSession
CREATE TABLE "ImpersonationSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "adminId" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImpersonationSession_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImpersonationSession_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ImpersonationSession_adminId_idx" ON "ImpersonationSession"("adminId");
CREATE INDEX "ImpersonationSession_expiresAt_idx" ON "ImpersonationSession"("expiresAt");
