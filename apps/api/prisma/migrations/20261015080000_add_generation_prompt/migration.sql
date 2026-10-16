-- 只增加可空字段：旧回复保留，不自动将旧正文推断为可执行生成请求。
ALTER TABLE `creation_turns` ADD COLUMN `generationPrompt` TEXT NULL;
