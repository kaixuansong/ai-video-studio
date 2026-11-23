import { afterEach, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { CreationTextStreams } from './creation-text-streams.js';

const redis = vi.hoisted(() => ({
  writer: { on: vi.fn(), eval: vi.fn(), hmget: vi.fn(), xrange: vi.fn(), duplicate: vi.fn(), disconnect: vi.fn() },
  reader: { on: vi.fn(), xread: vi.fn(), disconnect: vi.fn() },
}));
vi.mock('ioredis', () => ({ Redis: class { constructor() { return redis.writer; } } }));
afterEach(() => vi.resetAllMocks());
const config = { get: () => undefined } as unknown as ConfigService;

it('短期事件写Redis，快照携带同一游标；独立读取连接使用XREAD BLOCK等待新增', async () => {
  redis.writer.eval.mockResolvedValue('100-0');
  redis.writer.hmget.mockResolvedValue(['100-0', 'planning', '小狗']);
  redis.writer.duplicate.mockReturnValue(redis.reader);
  redis.reader.xread.mockResolvedValue([['stream', [['101-0', ['type', 'delta', 'phase', 'planning', 'text', '追球']]]]]);
  const store = new CreationTextStreams(config);
  expect(await store.append('t', 'planning', 'delta', '小狗')).toBe('100-0');
  expect(redis.writer.eval).toHaveBeenCalledWith(expect.any(String), 2,
    'aivideo:creation:{t}:events', 'aivideo:creation:{t}:text', 'delta', 'planning', '小狗', 3600);
  expect(await store.snapshot('t')).toEqual({ id: '100-0', type: 'snapshot', turnId: 't', draft: { phase: 'planning', text: '小狗' } });
  const reader = store.openReader('t', new AbortController().signal);
  expect(await reader.readAfter('100-0')).toEqual([{ id: '101-0', type: 'delta', turnId: 't', phase: 'planning', text: '追球' }]);
  expect(redis.reader.xread).toHaveBeenCalledExactlyOnceWith('COUNT', 100, 'BLOCK', 15000, 'STREAMS', 'aivideo:creation:{t}:events', '100-0');
  reader.close();
  expect(redis.reader.disconnect).toHaveBeenCalledOnce();
  expect(redis.writer.disconnect).not.toHaveBeenCalled();
  store.onModuleDestroy();
});

it('缓存消失返回空快照及不可恢复游标，离页能中断正在等待的Redis读取', async () => {
  redis.writer.hmget.mockResolvedValue([null, null, null]);
  redis.writer.xrange.mockResolvedValue([]);
  redis.writer.duplicate.mockReturnValue(redis.reader);
  let rejectRead!: (error: Error) => void;
  redis.reader.xread.mockImplementation(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
  redis.reader.disconnect.mockImplementation(() => rejectRead(new Error('Connection is closed')));
  const store = new CreationTextStreams(config);
  expect(await store.snapshot('t')).toEqual({ id: '0-0', type: 'snapshot', turnId: 't', draft: null });
  expect(await store.canResume('t', '100-0')).toBe(false);
  const controller = new AbortController();
  const reader = store.openReader('t', controller.signal);
  const pending = reader.readAfter('100-0');
  const closed = expect(pending).rejects.toThrow('Connection is closed');
  controller.abort(); await closed;
  expect(redis.writer.disconnect).not.toHaveBeenCalled();
  store.onModuleDestroy();
});
