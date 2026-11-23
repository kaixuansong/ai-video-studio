import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { ConversationsController } from './conversations.controller.js';
import type { ConversationsService } from './conversations.service.js';
import type { CreationRunsService } from './creation-runs.service.js';
import type { ReferenceImagesService } from './reference-images.service.js';
import type { RunTextEvent } from './creation-run-text.js';

function response(untilId: string) {
  const output: string[] = [];
  const target = Object.assign(new EventEmitter(), {
    destroyed: false, writableEnded: false,
    setHeader: vi.fn(), flushHeaders: vi.fn(),
    write(frame: string) {
      output.push(frame);
      if (frame.startsWith(`id: ${untilId}\n`)) queueMicrotask(() => { target.destroyed = true; target.emit('close'); });
      // 首次写入模拟背压，确认等待drain不会丢失当前事件。
      if (output.length === 1) { queueMicrotask(() => target.emit('drain')); return false; }
      return true;
    },
    destroy() { target.destroyed = true; target.emit('close'); },
  });
  return { output, target: target as unknown as Response };
}

function controller(runs: object) {
  return new ConversationsController({} as ConversationsService, {} as ReferenceImagesService, runs as CreationRunsService);
}

it('新页面先接收快照高水位，再读取快照之后的增量，关闭只释放接收', async () => {
  const runs = { snapshot: vi.fn().mockResolvedValue({}),
    textSnapshot: vi.fn().mockResolvedValue({ id: '102-0', type: 'snapshot', turnId: 't', draft: { phase: 'planning', text: '小狗' } }),
    openTextReader: vi.fn(),
  };
  const reader = { readAfter: vi.fn().mockResolvedValue([{ id: '103-0', type: 'delta', turnId: 't', phase: 'planning', text: '追球' }]), close: vi.fn() };
  runs.openTextReader.mockReturnValue(reader);
  const res = response('103-0');
  await controller(runs).streamRunText('c', 't', undefined, res.target);
  expect(runs.snapshot).toHaveBeenCalledExactlyOnceWith('c', 't');
  expect(reader.readAfter).toHaveBeenCalledExactlyOnceWith('102-0');
  expect(reader.close).toHaveBeenCalledOnce();
  expect(res.output.map(frame => JSON.parse(frame.split('data: ')[1]!))).toMatchObject([
    { id: '102-0', type: 'snapshot', draft: { text: '小狗' } }, { id: '103-0', type: 'delta', text: '追球' },
  ]);
});

it('携带102重连时补发103到500，分页后继续追赶补发期间产生的501', async () => {
  const events: RunTextEvent[] = Array.from({ length: 398 }, (_, index) => ({
    id: `${index + 103}-0`, turnId: 't', type: 'delta', phase: 'planning', text: String(index + 103),
  }));
  const reader = { close: vi.fn(),
    readAfter: vi.fn(async (cursor: string) => {
      const page = events.filter(event => Number(event.id.split('-')[0]) > Number(cursor.split('-')[0])).slice(0, 100);
      if (cursor === '102-0') events.push({ id: '501-0', turnId: 't', type: 'delta', phase: 'planning', text: '最新文字' });
      return page;
    }),
  };
  const runs = { snapshot: vi.fn().mockResolvedValue({}), textSnapshot: vi.fn(),
    canResumeText: vi.fn().mockResolvedValue(true), openTextReader: vi.fn().mockReturnValue(reader) };
  const res = response('501-0');
  await controller(runs).streamRunText('c', 't', '102-0', res.target);
  expect(runs.textSnapshot).not.toHaveBeenCalled();
  const ids = res.output.map(frame => JSON.parse(frame.split('data: ')[1]!).id);
  expect(ids).toEqual(Array.from({ length: 399 }, (_, index) => `${index + 103}-0`));
  expect(reader.readAfter.mock.calls.map(([cursor]) => cursor)).toEqual(['102-0', '202-0', '302-0', '402-0']);
});

it('游标缓存过期返回可重置的快照，不重放生成请求', async () => {
  const reader = { close: vi.fn(), readAfter: vi.fn() };
  const runs = { snapshot: vi.fn().mockResolvedValue({}), canResumeText: vi.fn().mockResolvedValue(false),
    textSnapshot: vi.fn().mockResolvedValue({ id: '0-0', type: 'snapshot', turnId: 't', draft: null }),
    openTextReader: vi.fn().mockReturnValue(reader) };
  const res = response('0-0');
  await controller(runs).streamRunText('c', 't', '102-0', res.target);
  expect(JSON.parse(res.output[0]!.split('data: ')[1]!)).toMatchObject({ type: 'snapshot', id: '0-0', draft: null, expired: true });
  expect(reader.readAfter).not.toHaveBeenCalled();
  expect(reader.close).toHaveBeenCalledOnce();
});
