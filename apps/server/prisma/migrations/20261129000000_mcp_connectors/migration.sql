-- apps/server/prisma/migrations/20261129000000_mcp_connectors/migration.sql
CREATE TABLE "connector_grants" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT,
  "connectorId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'available',
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "connector_grants_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "connector_grants_userId_sessionId_connectorId_key"
  ON "connector_grants"("userId", "sessionId", "connectorId");
CREATE INDEX "connector_grants_userId_idx" ON "connector_grants"("userId");

CREATE TABLE "connector_audits" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "connectorId" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "durationMs" INTEGER NOT NULL DEFAULT 0,
  "redactedSummary" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "connector_audits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "connector_audits_userId_createdAt_idx"
  ON "connector_audits"("userId", "createdAt");
