CREATE TABLE `creation_text_events` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `turnId` VARCHAR(191) NOT NULL,
  `type` VARCHAR(191) NOT NULL,
  `phase` VARCHAR(191) NOT NULL,
  `text` LONGTEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `creation_text_events_turnId_id_idx` (`turnId`, `id`),
  CONSTRAINT `creation_text_events_turnId_fkey` FOREIGN KEY (`turnId`) REFERENCES `creation_runs` (`turnId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
