-- 仅增加字段，旧轮次不获得自动执行权限，不修改已有任务或视频。
ALTER TABLE `creation_turns`
    ADD COLUMN `agentDecision` JSON NULL,
    ADD COLUMN `generationConsent` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `executionClaimedAt` DATETIME(3) NULL,
    ADD COLUMN `executionError` TEXT NULL;
