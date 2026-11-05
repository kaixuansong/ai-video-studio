CREATE TABLE `reference_images` (
    `turnId` VARCHAR(191) NOT NULL,
    `status` ENUM('processing', 'succeeded', 'failed', 'unconfirmed') NOT NULL DEFAULT 'processing',
    `model` VARCHAR(191) NOT NULL,
    `size` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NULL,
    `errorMessage` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `reference_images_assetId_key`(`assetId`),
    PRIMARY KEY (`turnId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `reference_images` ADD CONSTRAINT `reference_images_turnId_fkey` FOREIGN KEY (`turnId`) REFERENCES `creation_turns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `reference_images` ADD CONSTRAINT `reference_images_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `assets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
