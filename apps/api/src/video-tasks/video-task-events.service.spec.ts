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

it('规划时切页：先观察原运行，视频任务出现后交给前端继续订阅，不启动生成', async () => {
  getRunTask.mockResolvedValueOnce({ task: null, active: true })
    .mockResolvedValueOnce({ task: { taskId: 'a', status: 'running' }, active: true });
  const send = vi.fn();
  events.observe([], send, ['turn-a']);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenLastCalledWith({ type: 'run', turnId: 'turn-a', task: null, active: true });
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenLastCalledWith({ type: 'run', turnId: 'turn-a', task: { taskId: 'a', status: 'running' }, active: true });
  await vi.advanceTimersByTimeAsync(9000);
  expect(getRunTask).toHaveBeenCalledTimes(2);
});
