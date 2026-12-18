import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VideoTasksService } from './video-tasks.service.js';
import { VideoTaskEventsService } from './video-task-events.service.js';

vi.mock('./video-tasks.service.js', () => ({ VideoTasksService: class {} }));
const get = vi.fn();
const getRunTask = vi.fn();
let events: VideoTaskEventsService;
beforeEach(() => {
  vi.useFakeTimers(); get.mockReset(); getRunTask.mockReset();
  events = new VideoTaskEventsService({ get, getRunTask } as unknown as VideoTasksService);
});
afterEach(() => { events.onModuleDestroy(); vi.useRealTimers(); });

it('每三秒查一次，状态不变不推送，后加入的连接单独收到当前状态', async () => {
  get.mockResolvedValue({ taskId: 'a', status: 'running' });
  const first = vi.fn(), second = vi.fn();
  events.observe(['a'], first);
  await vi.advanceTimersByTimeAsync(6000);
  expect(get).toHaveBeenCalledTimes(3);
  events.observe(['a'], second);
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  get.mockResolvedValue({ taskId: 'a', status: 'succeeded', assetId: 'asset' });
  await vi.advanceTimersByTimeAsync(9000);
  expect(get).toHaveBeenCalledTimes(4);
  for (const listener of [first, second]) expect(listener).toHaveBeenCalledTimes(2);
});

it('仅时间戳变化不推送，视频完成后仍推送收尾说明的终态', async () => {
  const run = { status: 'completed', summaryState: 'processing', updatedAt: 'v1' };
  getRunTask.mockResolvedValueOnce({ run, task: null, active: true })
    .mockResolvedValueOnce({ run: { ...run, updatedAt: 'v2' }, task: null, active: true })
    .mockResolvedValue({ run: { ...run, summaryState: 'completed' }, task: null, active: false });
  const send = vi.fn();
  events.observe([], send, ['turn-a']);
  await vi.advanceTimersByTimeAsync(9000);
  expect(getRunTask).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ active: false }));
});

it('多个订阅者共享查询，状态完成后推送并停止查询', async () => {
  get.mockResolvedValueOnce({ taskId: 'a', status: 'running' })
    .mockResolvedValueOnce({ taskId: 'a', status: 'succeeded', assetId: 'asset-a' });
  const first = vi.fn(), second = vi.fn();
  events.observe(['a'], first); events.observe(['a'], second);
  await vi.advanceTimersByTimeAsync(0);
  expect(get).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(3000);
  for (const send of [first, second]) expect(send).toHaveBeenLastCalledWith({
    type: 'task', task: { taskId: 'a', status: 'succeeded', assetId: 'asset-a' },
  });
  await vi.advanceTimersByTimeAsync(9000);
  expect(get).toHaveBeenCalledTimes(2);
});

it('关闭最后一个订阅释放观察，重连重新读取数据库最新结果', async () => {
  get.mockResolvedValue({ taskId: 'a', status: 'running' });
  const send = vi.fn();
  const stop = events.observe(['a'], send);
  await vi.advanceTimersByTimeAsync(0); stop();
  await vi.advanceTimersByTimeAsync(9000);
  expect(get).toHaveBeenCalledOnce();
  get.mockResolvedValue({ taskId: 'a', status: 'succeeded' });
  events.observe(['a'], send);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenLastCalledWith({ type: 'task', task: { taskId: 'a', status: 'succeeded' } });
});

it('读取失败只通知和重查，不修改任务为失败；卸载后晚到结果不通知', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ taskId: 'a', status: 'succeeded' });
  const send = vi.fn();
  events.observe(['a'], send);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'query_error', taskId: 'a' }));
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenLastCalledWith({ type: 'task', task: { taskId: 'a', status: 'succeeded' } });
  let finish!: (value: unknown) => void;
  get.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const late = vi.fn();
  events.observe(['b'], late); events.onModuleDestroy();
  finish({ taskId: 'b', status: 'succeeded' });
  await vi.advanceTimersByTimeAsync(0);
  expect(late).not.toHaveBeenCalled();
});

it('规划时切页：视频出现后继续观察本轮，收尾完成才停止', async () => {
  const running = { status: 'running', updatedAt: '2026-11-25T00:00:00.000Z' };
  const completed = { status: 'completed', updatedAt: '2026-11-25T00:00:02.000Z' };
  getRunTask.mockResolvedValueOnce({ task: null, active: true, run: running })
    .mockResolvedValueOnce({ task: { taskId: 'a', status: 'running' }, active: true, run: running })
    .mockResolvedValueOnce({ task: { taskId: 'a', status: 'succeeded' }, active: false, run: completed });
  const send = vi.fn();
  events.observe([], send, ['turn-a']);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenLastCalledWith({ type: 'run', turnId: 'turn-a', task: null, active: true, run: running });
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenLastCalledWith({ type: 'run', turnId: 'turn-a', task: { taskId: 'a', status: 'running' }, active: true, run: running });
  await vi.advanceTimersByTimeAsync(9000);
  expect(send).toHaveBeenLastCalledWith({ type: 'run', turnId: 'turn-a', task: { taskId: 'a', status: 'succeeded' }, active: false, run: completed });
  expect(getRunTask).toHaveBeenCalledTimes(3);
});

it('没有视频的追问也发送创作状态，等待输入后不再轮询', async () => {
  const run = { status: 'needs_input', updatedAt: '2026-11-25T00:00:01.000Z' };
  getRunTask.mockResolvedValue({ task: null, active: false, run });
  const send = vi.fn();
  events.observe([], send, ['turn-a']);
  await vi.advanceTimersByTimeAsync(9000);
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'run', turnId: 'turn-a', task: null, active: false, run });
  expect(getRunTask).toHaveBeenCalledOnce();
});
