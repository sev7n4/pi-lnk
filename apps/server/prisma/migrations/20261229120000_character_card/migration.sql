-- CreateTable
CREATE TABLE "CharacterCard" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "alias" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "currentVersionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CharacterCard_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CharacterCardVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cardId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "turnaroundUrl" TEXT NOT NULL,
    "turnaroundSource" TEXT NOT NULL,
    "anchorPhrase" TEXT NOT NULL,
    "immutableTraits" TEXT NOT NULL,
    "voiceProfileId" TEXT NOT NULL,
    "voiceSource" TEXT NOT NULL,
    "voiceRefUrl" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CharacterCardVersion_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "CharacterCard" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StoryCharacterRef" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "storyId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StoryCharacterRef_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "Story" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StoryCharacterRef_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "CharacterCard" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CharacterCardBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "slot" TEXT NOT NULL DEFAULT 'primary',
    "cardVersionId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CharacterCardBinding_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CharacterCardBinding_cardVersionId_fkey" FOREIGN KEY ("cardVersionId") REFERENCES "CharacterCardVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "CharacterCard_userId_name_key" ON "CharacterCard"("userId", "name");

-- CreateIndex
CREATE INDEX "CharacterCard_userId_status_updatedAt_idx" ON "CharacterCard"("userId", "status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CharacterCardVersion_cardId_versionNo_key" ON "CharacterCardVersion"("cardId", "versionNo");

-- CreateIndex
CREATE UNIQUE INDEX "CharacterCardVersion_cardId_digest_key" ON "CharacterCardVersion"("cardId", "digest");

-- CreateIndex
CREATE INDEX "CharacterCardVersion_cardId_createdAt_idx" ON "CharacterCardVersion"("cardId", "createdAt");

-- CreateIndex
CREATE INDEX "CharacterCardVersion_voiceProfileId_idx" ON "CharacterCardVersion"("voiceProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "StoryCharacterRef_storyId_roleName_key" ON "StoryCharacterRef"("storyId", "roleName");

-- CreateIndex
CREATE INDEX "StoryCharacterRef_cardId_idx" ON "StoryCharacterRef"("cardId");

-- CreateIndex
CREATE UNIQUE INDEX "CharacterCardBinding_sessionId_nodeId_slot_key" ON "CharacterCardBinding"("sessionId", "nodeId", "slot");

-- CreateIndex
CREATE INDEX "CharacterCardBinding_userId_sessionId_idx" ON "CharacterCardBinding"("userId", "sessionId");

-- CreateIndex
CREATE INDEX "CharacterCardBinding_cardVersionId_idx" ON "CharacterCardBinding"("cardVersionId");
