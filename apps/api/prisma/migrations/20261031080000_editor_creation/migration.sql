ALTER TABLE `conversations` ADD COLUMN `editorProjectId` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `conversations_editorProjectId_key` ON `conversations`(`editorProjectId`);
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_editorProjectId_fkey` FOREIGN KEY (`editorProjectId`) REFERENCES `editor_projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
