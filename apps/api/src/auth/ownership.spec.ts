import { BadRequestException, type ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { OwnershipInterceptor } from './ownership.interceptor.js';
import { requestUser } from './request-user.js';
import { scopeArgs } from '../prisma/ownership.js';

describe('用户资源边界', () => {
  it('列表、按ID读取、批量写入和轮次查询均绑定当前用户', () => {
    requestUser.run({ id: 'u1' }, () => {
      expect(scopeArgs('Asset', 'findMany', {})).toEqual({ where: { AND: [{ ownerId: 'u1' }] } });
      expect(scopeArgs('CreationTurn', 'findUnique', { where: { id: 'other' } })).toEqual({
        where: { id: 'other', AND: [{ conversation: { ownerId: 'u1' } }] },
      });
      expect(scopeArgs('CreationTurn', 'findMany', {
        where: { conversationId: 'c1', AND: [{ id: { lt: 't2' } }, {}] },
      })).toEqual({
        where: { conversationId: 'c1', AND: [{ id: { lt: 't2' } }, {}, { conversation: { ownerId: 'u1' } }] },
      });
      expect(scopeArgs('CreationTurn', 'findMany', {
        where: { conversationId: 'c1', AND: { id: { lt: 't2' } } },
      })).toEqual({
        where: { conversationId: 'c1', AND: [{ id: { lt: 't2' } }, { conversation: { ownerId: 'u1' } }] },
      });
      expect(scopeArgs('EditorProject', 'create', { data: { name: 'mine' } })).toEqual({ data: { name: 'mine', ownerId: 'u1' } });
      expect(() => scopeArgs('Asset', 'create', { data: { ownerId: 'u2' } })).toThrow();
    });
  });

  it('video-tasks 订阅超过 100 个 ID 时在查库前直接拒绝', async () => {
    const findUnique = vi.fn();
    const prisma = { generationTask: { findUnique } } as unknown as PrismaService;
    const interceptor = new OwnershipInterceptor(prisma);
    const ids = Array.from({ length: 101 }, (_, idx) => `task-${idx}`).join(',');
    const req = { user: { id: 'u1', username: 'alice' }, path: '/video-tasks/events', params: {}, body: {}, query: { ids } };
    const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;

    await expect(firstValueFrom(interceptor.intercept(ctx, { handle: () => of('ok') }))).rejects.toThrow(BadRequestException);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
