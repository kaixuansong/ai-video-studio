-- AlterTable
ALTER TABLE `generation_tasks` ADD COLUMN `kind` ENUM('video', 'music') NOT NULL DEFAULT 'video';
