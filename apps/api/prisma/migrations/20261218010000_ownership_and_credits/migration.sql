ALTER TABLE users ADD COLUMN role VARCHAR(191) NOT NULL DEFAULT 'USER',
  ADD COLUMN videoCredits INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN modelCredits INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN imageCredits INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN sessionVersion INTEGER NOT NULL DEFAULT 0;
INSERT INTO users (id, username, passwordHash, role, createdAt, updatedAt)
VALUES ('bootstrap-admin', 'studio-admin', 'DISABLED_RUN_BOOTSTRAP', 'ADMIN', NOW(3), NOW(3));
ALTER TABLE conversations ADD COLUMN ownerId VARCHAR(191) NOT NULL DEFAULT 'bootstrap-admin',
  ADD INDEX conversations_ownerId_idx(ownerId), ADD FOREIGN KEY(ownerId) REFERENCES users(id);
ALTER TABLE editor_projects ADD COLUMN ownerId VARCHAR(191) NOT NULL DEFAULT 'bootstrap-admin',
  ADD INDEX editor_projects_ownerId_idx(ownerId), ADD FOREIGN KEY(ownerId) REFERENCES users(id);
ALTER TABLE assets ADD COLUMN ownerId VARCHAR(191) NOT NULL DEFAULT 'bootstrap-admin',
  ADD INDEX assets_ownerId_idx(ownerId), ADD FOREIGN KEY(ownerId) REFERENCES users(id);
ALTER TABLE generation_tasks ADD COLUMN ownerId VARCHAR(191) NOT NULL DEFAULT 'bootstrap-admin',
  ADD INDEX generation_tasks_ownerId_idx(ownerId), ADD FOREIGN KEY(ownerId) REFERENCES users(id);
CREATE TABLE usage_budgets (id VARCHAR(191) NOT NULL PRIMARY KEY, remaining INTEGER NOT NULL);
INSERT INTO usage_budgets VALUES ('video', 20), ('image', 20), ('model', 200);
CREATE TABLE auth_limits (id VARCHAR(191) NOT NULL PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0);
