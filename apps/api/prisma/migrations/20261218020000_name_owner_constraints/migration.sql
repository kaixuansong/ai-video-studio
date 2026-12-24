-- DropForeignKey
ALTER TABLE `assets` DROP FOREIGN KEY `assets_ibfk_1`;

-- DropForeignKey
ALTER TABLE `conversations` DROP FOREIGN KEY `conversations_ibfk_1`;

-- DropForeignKey
ALTER TABLE `editor_projects` DROP FOREIGN KEY `editor_projects_ibfk_1`;

-- DropForeignKey
ALTER TABLE `generation_tasks` DROP FOREIGN KEY `generation_tasks_ibfk_1`;

-- AddForeignKey
ALTER TABLE `generation_tasks` ADD CONSTRAINT `generation_tasks_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assets` ADD CONSTRAINT `assets_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `editor_projects` ADD CONSTRAINT `editor_projects_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
