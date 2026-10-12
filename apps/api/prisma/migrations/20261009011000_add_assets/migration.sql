-- CreateTable
CREATE TABLE `assets` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `type` ENUM('video', 'image', 'audio') NOT NULL DEFAULT 'video',
    `storageKey` VARCHAR(191) NOT NULL,
    `mimeType` VARCHAR(191) NOT NULL,
    `ratio` VARCHAR(191) NULL,
    `duration` INTEGER NULL,
    `generationTaskId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `assets_storageKey_key`(`storageKey`),
    UNIQUE INDEX `assets_generationTaskId_key`(`generationTaskId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `assets` ADD CONSTRAINT `assets_generationTaskId_fkey` FOREIGN KEY (`generationTaskId`) REFERENCES `generation_tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
