CREATE TABLE `creation_runs` (
  `turnId` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'queued',
  `policy` JSON NOT NULL,
  `steps` JSON NOT NULL,
  `decisionCount` INTEGER NOT NULL DEFAULT 0,
  `stopRequested` BOOLEAN NOT NULL DEFAULT false,
  `message` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`turnId`),
  INDEX `creation_runs_status_idx` (`status`),
  CONSTRAINT `creation_runs_turnId_fkey` FOREIGN KEY (`turnId`) REFERENCES `creation_turns` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
