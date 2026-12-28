-- CreateTable
CREATE TABLE "CreationChain" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "storyId" TEXT,
    "sessionId" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'drama_short',
    "planJson" TEXT NOT NULL,
    "planDigest" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "currentStage" TEXT NOT NULL DEFAULT 'S1',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CreationChainStage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chainId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "artifactNodeId" TEXT,
    "artifactHash" TEXT,
    "staleFromStage" TEXT,
    "autoRerunCount" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "CreationChainStage_chainId_stageId_key" ON "CreationChainStage"("chainId", "stageId");

