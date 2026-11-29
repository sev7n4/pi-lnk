-- 修正 20261129000000_mcp_connectors：TIMESTAMP(3) 列型不被 Prisma SQLite 连接器支持
-- （实态：grant upsert 写入后回读报 "Inconsistent column data: Conversion failed:
--   Value TIMESTAMP(3) not supported"，HTTP 500）。仓库惯例为 DATETIME，此处重建两表。
-- 表均为新表且行数极小，逐行拷贝重建无数据风险。
PRAGMA foreign_keys=OFF;

CREATE TABLE "connector_grants_new" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT,
  "connectorId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'available',
  "grantedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" DATETIME,
  CONSTRAINT "connector_grants_pkey" PRIMARY KEY ("id")
);
INSERT INTO "connector_grants_new" ("id", "userId", "sessionId", "connectorId", "status", "grantedAt", "revokedAt")
  SELECT "id", "userId", "sessionId", "connectorId", "status", "grantedAt", "revokedAt" FROM "connector_grants";
DROP TABLE "connector_grants";
ALTER TABLE "connector_grants_new" RENAME TO "connector_grants";
CREATE UNIQUE INDEX "connector_grants_userId_sessionId_connectorId_key"
  ON "connector_grants"("userId", "sessionId", "connectorId");
CREATE INDEX "connector_grants_userId_idx" ON "connector_grants"("userId");

CREATE TABLE "connector_audits_new" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "connectorId" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "durationMs" INTEGER NOT NULL DEFAULT 0,
  "redactedSummary" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "connector_audits_pkey" PRIMARY KEY ("id")
);
INSERT INTO "connector_audits_new" ("id", "userId", "sessionId", "connectorId", "tool", "decision", "status", "durationMs", "redactedSummary", "createdAt")
  SELECT "id", "userId", "sessionId", "connectorId", "tool", "decision", "status", "durationMs", "redactedSummary", "createdAt" FROM "connector_audits";
DROP TABLE "connector_audits";
ALTER TABLE "connector_audits_new" RENAME TO "connector_audits";
CREATE INDEX "connector_audits_userId_createdAt_idx"
  ON "connector_audits"("userId", "createdAt");

PRAGMA foreign_keys=ON;
