-- 增量添加可空引用；旧轮次自然保持文生视频，不重写历史或删除文件。
ALTER TABLE `creation_turns` ADD COLUMN `firstFrameAssetId` VARCHAR(191) NULL;
CREATE INDEX `creation_turns_firstFrameAssetId_idx` ON `creation_turns`(`firstFrameAssetId`);
ALTER TABLE `creation_turns` ADD CONSTRAINT `creation_turns_firstFrameAssetId_fkey`
  FOREIGN KEY (`firstFrameAssetId`) REFERENCES `assets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
