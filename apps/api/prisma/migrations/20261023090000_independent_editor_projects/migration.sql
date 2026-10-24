-- 保留已有任务与资产，仅允许上传资产没有生成任务。
ALTER TABLE `assets` DROP FOREIGN KEY `assets_generationTaskId_fkey`;
ALTER TABLE `assets` MODIFY `generationTaskId` VARCHAR(191) NULL;
ALTER TABLE `assets` ADD CONSTRAINT `assets_generationTaskId_fkey` FOREIGN KEY (`generationTaskId`) REFERENCES `generation_tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE `editor_projects` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `snapshot` JSON NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
