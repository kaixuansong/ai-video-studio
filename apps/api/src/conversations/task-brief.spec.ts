import { expect, it } from 'vitest';
import { applyTaskUpdate, readTaskBrief } from './task-brief.js';

const initial = () => applyTaskUpdate(null, { mode: 'new', goal: { text: '自然生活感的新品拿铁视频', sourceTurnId: 'first' }, changes: [
  { key: 'product', text: '桂花燕麦拿铁', sourceTurnId: 'first' },
  { key: 'style', text: '不要硬广告', sourceTurnId: 'first' },
  { key: 'cup', text: '透明玻璃杯', sourceTurnId: 'first' },
] }, 'first');

it('任务更新只替换变化项，未修改要求及原消息来源保留', () => {
  const previous = initial();
  const next = applyTaskUpdate(previous, { mode: 'continue', goal: null, changes: [
    { key: 'cup', text: '白色陶瓷杯', sourceTurnId: 'second' },
  ] }, 'second');
  expect(next).toMatchObject({ rootTurnId: 'first', revision: 2, goalSourceTurnId: 'first', updatedByTurnId: 'second' });
  expect(next.requirements).toEqual([
    { key: 'product', text: '桂花燕麦拿铁', sourceTurnId: 'first' },
    { key: 'style', text: '不要硬广告', sourceTurnId: 'first' },
    { key: 'cup', text: '白色陶瓷杯', sourceTurnId: 'second' },
  ]);
  expect(previous.requirements[2]!.text).toBe('透明玻璃杯');
});

it('明确取消要求和开始新任务不会留下旧约束', () => {
  const removed = applyTaskUpdate(initial(), { mode: 'continue', goal: null,
    changes: [{ key: 'cup', text: null, sourceTurnId: 'second' }] }, 'second');
  expect(removed.requirements.map(item => item.key)).toEqual(['product', 'style']);
  const next = applyTaskUpdate(removed, { mode: 'new', goal: { text: '小狗追球视频', sourceTurnId: 'third' }, changes: [] }, 'third');
  expect(next).toMatchObject({ rootTurnId: 'third', revision: 1, requirements: [] });
});

it('同轮采用参考图恢复不会重新修改已冻结的任务版本', () => {
  const previous = initial();
  const next = applyTaskUpdate(previous, { mode: 'continue', goal: null, changes: [] }, 'first');
  expect(next).toBe(previous);
  expect(readTaskBrief({ taskBrief: next })).toBe(next);
  expect(readTaskBrief(null)).toBeNull();
});

it('任务要求必须引用提供过的用户消息，首次可以从已有历史补齐', () => {
  const update = { mode: 'new', goal: { text: '自然咖啡视频', sourceTurnId: 'old' },
    changes: [{ key: 'style', text: '不要硬广告', sourceTurnId: 'old' }] };
  expect(() => applyTaskUpdate(null, update, 'current')).toThrow('更新格式错误');
  const brief = applyTaskUpdate(null, update, 'current', ['old', 'current']);
  expect(brief.goalSourceTurnId).toBe('old');
  expect(brief.requirements[0]!.sourceTurnId).toBe('old');
});

it('非法更新不静默清空任务，也不能在无目标时继续', () => {
  expect(() => applyTaskUpdate(initial(), undefined, 'second')).toThrow('缺少有效');
  expect(() => applyTaskUpdate(null, { mode: 'continue', goal: null, changes: [] }, 'first')).toThrow('没有可继续');
});
