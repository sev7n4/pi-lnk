-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_CreationChainStage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chainId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "artifactNodeId" TEXT,
    "artifactNodeIds" TEXT,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "artifactHash" TEXT,
    "staleFromStage" TEXT,
    "autoRerunCount" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_CreationChainStage" ("artifactHash", "artifactNodeId", "autoRerunCount", "chainId", "detail", "id", "stageId", "staleFromStage", "status", "updatedAt") SELECT "artifactHash", "artifactNodeId", "autoRerunCount", "chainId", "detail", "id", "stageId", "staleFromStage", "status", "updatedAt" FROM "CreationChainStage";
DROP TABLE "CreationChainStage";
ALTER TABLE "new_CreationChainStage" RENAME TO "CreationChainStage";
CREATE UNIQUE INDEX "CreationChainStage_chainId_stageId_key" ON "CreationChainStage"("chainId", "stageId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "CreationChain_sessionId_key" ON "CreationChain"("sessionId");

