-- AlterTable
ALTER TABLE "CharacterCardBinding" ADD COLUMN "sourceNodeId" TEXT;
ALTER TABLE "CharacterCardBinding" ADD COLUMN "edgeId" TEXT;

-- CreateIndex
CREATE INDEX "CharacterCardBinding_edgeId_idx" ON "CharacterCardBinding"("edgeId");

-- CreateIndex
CREATE INDEX "CharacterCardBinding_sourceNodeId_idx" ON "CharacterCardBinding"("sourceNodeId");
