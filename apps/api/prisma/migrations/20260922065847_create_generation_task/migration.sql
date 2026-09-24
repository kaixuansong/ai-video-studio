-- CreateTable
CREATE TABLE `generation_tasks` (
    `id` VARCHAR(191) NOT NULL,
    `providerTaskId` VARCHAR(191) NULL,
    `prompt` TEXT NOT NULL,
    `status` ENUM('queued', 'running', 'cancelled', 'succeeded', 'failed') NOT NULL DEFAULT 'queued',
    `provider` ENUM('mock', 'ark') NOT NULL,
    `ratio` VARCHAR(191) NOT NULL,
    `duration` INTEGER NOT NULL DEFAULT 5,
    `resolution` VARCHAR(191) NOT NULL DEFAULT '720p',
    `seed` INTEGER NOT NULL DEFAULT -1,
    `videoUrl` TEXT NULL,
    `errorMessage` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `generation_tasks_providerTaskId_key`(`providerTaskId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
