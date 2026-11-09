import { beforeEach, expect, it, vi } from 'vitest';
import { requestAgentModel } from './agent-model.js';
import { requestVideoResultSummary, type VideoResultReview } from './video-result-summary.js';

vi.mock('./agent-model.js', () => ({ requestAgentModel: vi.fn() }));
const config = { apiKey: 'test', baseUrl: 'https://test.invalid', model: 'test' };
const readCall = (taskId = 'task') => ({ id: 'review-call', type: 'function' as const, function: { name: 'understand_video',
  arguments: JSON.stringify({ taskId, mode: 'describe', question: '小狗是否追足球，结尾是否停在球旁？' }) } });
function options() {
  return { allowRead: true, skipReason: '预算不足', reserve: vi.fn().mockResolvedValue(true),
    read: vi.fn().mockResolvedValue({ assetId: 'asset', content: '小狗追的是网球，结尾仍在跑。' }),
    save: vi.fn<(review: VideoResultReview) => Promise<void>>().mockResolvedValue() };
}
beforeEach(() => vi.resetAllMocks());

it('结果核对先保存占用和真实观察，工具ID配对，最终说明禁工具且只有一个读取工具', async () => {
  const hooks = options();
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '先核对动作和结尾。', call: readCall() })
    .mockResolvedValueOnce({ content: '物体不符合：是网球。结尾不符合：仍在跑。', call: null });
  hooks.read.mockImplementationOnce(async () => {
    expect(hooks.save).toHaveBeenCalledWith(expect.objectContaining({ state: 'processing', taskId: 'task' }));
    return { assetId: 'asset', content: '小狗追的是网球，结尾仍在跑。' };
  });
  const reply = await requestVideoResultSummary(config, [], 'turn', 'task', hooks);
  expect(reply.review).toMatchObject({ state: 'completed', taskId: 'task', assetId: 'asset' });
  expect(hooks.read).toHaveBeenCalledOnce(); expect(hooks.reserve).toHaveBeenCalledTimes(2);
  const final = vi.mocked(requestAgentModel).mock.calls[1]!;
  expect(final[2]).toBe(false);
  expect(final[1][0]!.content).toContain('使用1～3句简短中文纯文本');
  expect(final[1][0]!.content).toContain('不输出turnId、taskId、assetId');
  expect(final[1].find(item => item.role === 'tool')).toMatchObject({ tool_call_id: 'review-call', content: expect.stringContaining('网球') });
  expect(final[4]!.map(tool => tool.function.name)).toEqual(['understand_video']);
});

it('不需要核对或预算不允许就不读，读取失败不重试也不再花钱生成说明', async () => {
  const noRead = options();
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '视频已保存，尚未核对画面。', call: null });
  expect((await requestVideoResultSummary(config, [], 't', 'task', noRead)).review.state).toBe('skipped');
  expect(noRead.read).not.toHaveBeenCalled();
  const noBudget = options(); noBudget.reserve.mockResolvedValue(false);
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call: readCall() });
  expect((await requestVideoResultSummary(config, [], 't', 'task', noBudget)).review.state).toBe('skipped');
  expect(noBudget.read).not.toHaveBeenCalled();
  const failed = options(); failed.read.mockRejectedValueOnce(new Error('理解服务不可用'));
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call: readCall() });
  const result = await requestVideoResultSummary(config, [], 't', 'task', failed);
  expect(result.review).toMatchObject({ state: 'failed', error: '理解服务不可用' });
  expect(result.content).toContain('视频已生成并保留');
  expect(failed.read).toHaveBeenCalledOnce(); expect(requestAgentModel).toHaveBeenCalledTimes(3);
});

it('拒绝核对其他视频或借收尾再次生成，任何实际读取之前拒绝', async () => {
  for (const call of [readCall('other'), { ...readCall(), function: { name: 'generate_video', arguments: '{}' } }]) {
    const hooks = options();
    vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call });
    await expect(requestVideoResultSummary(config, [], 't', 'task', hooks)).rejects.toThrow('参数无效');
    expect(hooks.read).not.toHaveBeenCalled(); expect(hooks.reserve).not.toHaveBeenCalled();
  }
});
