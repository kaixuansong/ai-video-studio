ALTER TABLE `conversations`
    ADD COLUMN `contextSummary` TEXT NULL,
    ADD COLUMN `summaryThroughTurnId` VARCHAR(191) NULL,
    ADD COLUMN `summaryVersion` INTEGER NOT NULL DEFAULT 0;
