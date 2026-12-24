import { ForbiddenException } from '@nestjs/common';
import { requestUser } from '../auth/request-user.js';

const roots = new Set(['Conversation', 'Asset', 'GenerationTask', 'EditorProject']);
export function ownerFilter(model: string, id: string): Record<string, unknown> | null {
  if (roots.has(model)) return { ownerId: id };
  if (model === 'CreationTurn') return { conversation: { ownerId: id } };
  if (model === 'CreationRun' || model === 'ReferenceImage') return { turn: { conversation: { ownerId: id } } };
  return null;
}
// 执行前限制所有模型级读写；嵌套关联由入口逐个核验，不允许客户端提供 ownerId。
export function scopeArgs(model: string, operation: string, args: unknown) {
  const user = requestUser.getStore();
  if (!user) return args; // 仅内部启动恢复/迁移；HTTP 由全局认证和上下文拦截器覆盖。
  const filter = ownerFilter(model, user.id);
  if (!filter) return args;
  const value = (args ?? {}) as { where?: Record<string, unknown>; data?: Record<string, unknown>; create?: Record<string, unknown> };
  if (/^(find|count|aggregate|groupBy|update|delete|upsert)/.test(operation)) {
    const existing = value.where?.AND;
    const andList = Array.isArray(existing) ? [...existing, filter] : existing ? [existing, filter] : [filter];
    value.where = { ...value.where, AND: andList };
  }
  if (roots.has(model) && ['create', 'createMany', 'upsert'].includes(operation)) {
    const records = operation === 'upsert' ? value.create : value.data;
    for (const record of Array.isArray(records) ? records : [records]) {
      if (!record) continue;
      if (record.ownerId && record.ownerId !== user.id) throw new ForbiddenException('不能指定其他用户');
      record.ownerId = user.id;
    }
  }
  return value;
}
