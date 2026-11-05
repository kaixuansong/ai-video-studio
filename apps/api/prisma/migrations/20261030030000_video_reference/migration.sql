-- 只新增可空快照列，旧轮次保持NULL；不重写或删除原视频/方案。
ALTER TABLE `creation_turns` ADD COLUMN `videoReference` JSON NULL;
