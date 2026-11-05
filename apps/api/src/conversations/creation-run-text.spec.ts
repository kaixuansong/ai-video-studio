import { expect, it, vi } from 'vitest';
import { CreationRunText } from './creation-run-text.js';

it('文字订阅补齐当前前缀，退订不影响草稿推进，结束不重播旧文字', () => {
  const channel = new CreationRunText();
  const append = channel.begin('t', 'planning'); append('小狗');
  const first = vi.fn(); const stop = channel.observe('t', first);
  expect(first).toHaveBeenLastCalledWith({ type: 'draft', turnId: 't', phase: 'planning', text: '小狗' });
  append('追球'); expect(first).toHaveBeenLastCalledWith({ type: 'delta', turnId: 't', phase: 'planning', text: '追球' });
  stop(); append('。'); expect(first).toHaveBeenCalledTimes(2);
  const second = vi.fn(); channel.observe('t', second);
  expect(second).toHaveBeenLastCalledWith({ type: 'draft', turnId: 't', phase: 'planning', text: '小狗追球。' });
  channel.end('t', 'planning'); expect(second).toHaveBeenLastCalledWith({ type: 'end', turnId: 't', phase: 'planning' });
  const reopened = vi.fn(); channel.observe('t', reopened); expect(reopened).not.toHaveBeenCalled();
});

it('观察者异常和迟到片段不干扰下一阶段，清理后不再发送', () => {
  const channel = new CreationRunText();
  channel.observe('t', () => { throw new Error('页面连接已断开'); });
  const old = channel.begin('t', 'planning'); old('旧草稿'); channel.end('t', 'planning');
  const append = channel.begin('t', 'summary'); const listener = vi.fn(); channel.observe('t', listener);
  old('迟到'); expect(listener).toHaveBeenCalledTimes(1);
  append('已保存'); expect(listener).toHaveBeenLastCalledWith({ type: 'delta', turnId: 't', phase: 'summary', text: '已保存' });
  channel.clear(); append('迟到结果'); expect(listener).toHaveBeenCalledTimes(2);
});
