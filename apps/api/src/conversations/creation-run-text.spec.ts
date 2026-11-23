import { expect, it } from 'vitest';
import { CreationRunText } from './creation-run-text.js';
import { textEventStore } from '../../test/text-event-store.js';

it('新页面恢复快照及对应游标，原页补游标后的增量；补发期间的新文字不会遗漏', async () => {
  const store = textEventStore(); const channel = new CreationRunText(store);
  const append = await channel.begin('t', 'planning'); await append('小狗');
  const snapshot = await channel.snapshot('t');
  expect(snapshot).toEqual({ id: '2-0', type: 'snapshot', turnId: 't', draft: { phase: 'planning', text: '小狗' } });
  await append('追球');
  const reader = channel.openReader('t', new AbortController().signal);
  const replay = await reader.readAfter(snapshot.id);
  expect(replay).toEqual([{ id: '3-0', type: 'delta', turnId: 't', phase: 'planning', text: '追球' }]);
  await append('。');
  expect(await reader.readAfter(replay.at(-1)!.id)).toMatchObject([{ id: '4-0', text: '。' }]);
  await channel.end('t', 'planning');
  // 新实例仍能读取持久日志，不依赖原内存；结束后的新页面不显示旧临时草稿。
  const reopened = new CreationRunText(store);
  expect(await reopened.snapshot('t')).toEqual({ id: '5-0', type: 'snapshot', turnId: 't', draft: null });
  expect(await reader.readAfter('4-0')).toMatchObject([{ id: '5-0', type: 'end' }]);
});

it('不同轮次互不串流，阶段切换和清理后拒绝旧回调，快照读取期间新增事件留给游标补发', async () => {
  const store = textEventStore(); const channel = new CreationRunText(store);
  const old = await channel.begin('t', 'planning'); await old('旧草稿'); await channel.end('t', 'planning');
  const append = await channel.begin('t', 'summary');
  await old('迟到'); await append('已保存');
  const other = await channel.begin('other', 'planning'); await other('其他任务');
  const reader = channel.openReader('t', new AbortController().signal);
  expect(await channel.snapshot('t')).toMatchObject({ id: '5-0', draft: { phase: 'summary', text: '已保存' } });
  expect((await reader.readAfter('0-0')).every(event => event.turnId === 't')).toBe(true);
  const snapshot = await channel.snapshot('t');
  await append('新文字');
  expect(snapshot).toMatchObject({ id: '5-0', draft: { text: '已保存' } });
  expect(await reader.readAfter(snapshot.id)).toMatchObject([{ text: '新文字' }]);
  channel.clear(); await append('清理后的迟到结果');
  expect((await reader.readAfter(snapshot.id))).toHaveLength(1);
});
