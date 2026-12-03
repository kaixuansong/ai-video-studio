import { beforeEach, expect, it, vi } from 'vitest';
import { compactConversation, type HistoryContext } from './conversation-summary.js';
import { requestAgentModel } from './agent-model.js';
import { ContextBudgetError, estimateInputTokens } from './context-budget.js';
import type { HistoryGroup } from './context-budget.js';
import { getCreationContextBudget } from './model-context.js';

vi.mock('./agent-model.js', () => ({ requestAgentModel: vi.fn() }));
const config = { apiKey: 'test', baseUrl: 'https://test.invalid', model: 'test-model' };
// 小容量模拟模型，便于覆盖压缩边界；不是生产预算。
const context: HistoryContext = { system: { role: 'system', content: '系统规则' },
  current: [{ role: 'user', content: '本次需求' }], tools: [], budget: { totalTokens: 4500, outputTokens: 2048 } };
const group = (id: string, content = id): HistoryGroup => ({ turnId: id, messages: [
  { role: 'user', content: JSON.stringify({ turnId: id, prompt: content }) },
  { role: 'assistant', content: `方案-${id}` },
] });
beforeEach(() => vi.resetAllMocks());

it('短对话保留全部原文，不因为超过4轮就摘要', async () => {
  const history = Array.from({ length: 15 }, (_, i) => group(`t${i}`));
  const result = await compactConversation('', history, config, context);
  expect(result.history).toBe(history);
  expect(result.calls).toBe(0);
  expect(result.throughTurnId).toBeNull();
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('超预算时用旧摘要与新增旧消息更新摘要，近期完整轮次留原文', async () => {
  const history = [group('old', '旧方案'.repeat(1500)), group('recent', '背景换成白色')];
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '曾讨论暖色背景；近期原文包含后续修改。', call: null });
  const result = await compactConversation('用户不要文字。', history, config, context);
  expect(result.history).toEqual([history[1]]);
  expect(result.throughTurnId).toBe('old');
  expect(result.calls).toBe(1);
  const [, messages, allowTools, onDelta, tools, maxTokens] = vi.mocked(requestAgentModel).mock.calls[0]!;
  const input = JSON.parse(messages[1]!.content!);
  expect(input.previousSummary).toBe('用户不要文字。');
  expect(input.history.map((g: HistoryGroup) => g.turnId)).toEqual(['old']);
  expect(messages[0]!.content).toContain('区分用户明确要求');
  expect(allowTools).toBe(false); expect(tools).toEqual([]); expect(onDelta).toBeUndefined();
  expect(maxTokens).toBe(1024);
});

it('大批旧历史分批合并，后一批携带上一批摘要，近期原文不进入摘要调用', async () => {
  const history = Array.from({ length: 4 }, (_, i) => group(`old-${i}`, '旧方案'.repeat(1500)));
  history.push(group('recent', '用第二种方案'));
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '第一批摘要', call: null })
    .mockResolvedValue({ content: '合并后摘要', call: null });
  const result = await compactConversation('', history, config, context);
  expect(result.calls).toBeGreaterThan(1);
  expect(result.history.at(-1)).toEqual(history.at(-1));
  expect(JSON.parse(vi.mocked(requestAgentModel).mock.calls[1]![1][1]!.content!).previousSummary).toBe('第一批摘要');
  expect(vi.mocked(requestAgentModel).mock.calls.every(call => !call[1][1]!.content!.includes('用第二种方案'))).toBe(true);
});

it('摘要失败直接报错，不把旧历史假装压缩成功', async () => {
  vi.mocked(requestAgentModel).mockRejectedValue(new Error('模型超时'));
  const history = [group('old', '旧方案'.repeat(1500)), group('recent')];
  await expect(compactConversation('', history, config, context)).rejects.toThrow('模型超时');
  expect(history).toHaveLength(2);
});

it('最近完整轮次或单轮待摘要历史超限时明确停止，不截断半条消息', async () => {
  await expect(compactConversation('', [group('recent', '很长的对话'.repeat(5000))], config, context))
    .rejects.toBeInstanceOf(ContextBudgetError);
  await expect(compactConversation('', [group('old', '很长的对话'.repeat(5000)), group('recent')], config, context))
    .rejects.toThrow('单轮历史过长');
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('未指定应用软预算的调用只按硬上限处理，不隐藏额外阈值', async () => {
  const history = [group('old', '中文历史'.repeat(5000)), group('recent')];
  const result = await compactConversation('', history, config, { ...context, budget: { totalTokens: 1024 * 1024, outputTokens: 4096 } });
  expect(result.history).toBe(history);
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('百万模型容量仍按应用历史预算触发摘要，不等到模型满窗', async () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  const history = [group('old', '旧方案'.repeat(5000)), group('recent', '背景改成白色，不要字幕')];
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '旧方案为窗边拿铁。', call: null });
  const result = await compactConversation('', history, config, { ...context, budget });
  expect(result.throughTurnId).toBe('old');
  expect(result.history).toEqual([history[1]]);
  expect(result.calls).toBe(1);
  // 摘要输入本身可超过历史软预算，仍按摘要模型硬上限校验，旧消息不截断。
  const call = vi.mocked(requestAgentModel).mock.calls[0]!;
  expect(estimateInputTokens(call[1], [])).toBeGreaterThan(budget.historyTokens!);
  expect(JSON.parse(call[1][1]!.content!).history[0].messages).toEqual(history[0]!.messages);
});

it('触发压缩后近期原文以半个历史预算为目标，为后续消息留空间', async () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  const history = Array.from({ length: 8 }, (_, i) => group(`t${i}`, '内容'.repeat(1000)));
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '较早的拿铁方案摘要', call: null });
  const result = await compactConversation('', history, config, { ...context, budget });
  expect(result.history.map(item => item.turnId)).toEqual(['t5', 't6', 't7']);
  expect(estimateInputTokens(result.history.flatMap(item => item.messages), [])).toBeLessThanOrEqual(budget.recentTokens!);
  expect(result.throughTurnId).toBe('t4');
});

it('最近单轮超过历史软预算仍保留；有更早轮次则先压缩更早部分', async () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  const recent = group('recent', '近期长方案'.repeat(4000));
  const first = await compactConversation('', [recent], config, { ...context, budget });
  expect(first.history).toEqual([recent]);
  expect(first.calls).toBe(0);
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '旧目标摘要', call: null });
  const next = await compactConversation('', [group('old'), recent], config, { ...context, budget });
  expect(next.history).toEqual([recent]);
  expect(next.throughTurnId).toBe('old');
  expect(next.calls).toBe(1);
});

it('较小的配置同步缩小摘要输出，仍为近期原文留空间', async () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017', '1024');
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '精简摘要', call: null });
  await compactConversation('', [group('old', '旧方案'.repeat(1000)), group('recent')], config, { ...context, budget });
  expect(vi.mocked(requestAgentModel).mock.calls[0]![5]).toBe(512);
});

it('系统提示、本次输入和工具定义占用的空间也决定摘要边界', async () => {
  const history = [group('old', '旧历史'.repeat(1100)), group('recent')];
  expect((await compactConversation('', history, config, context)).calls).toBe(0);
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '旧历史摘要', call: null });
  const result = await compactConversation('', history, config, { ...context,
    tools: [{ type: 'function', function: { name: 'read_history', description: '工具说明'.repeat(200), parameters: { type: 'object' } } }] });
  expect(result.calls).toBe(1);
  expect(result.history.map(item => item.turnId)).toEqual(['recent']);
});

it('恰好达到输入上限保留全部历史，不另设百分比阈值', async () => {
  const history = [group('old'), group('recent')];
  const input = estimateInputTokens([context.system, ...history.flatMap(g => g.messages), ...context.current], []);
  const result = await compactConversation('', history, config, { ...context,
    budget: { totalTokens: input + 1024, outputTokens: 1024 } });
  expect(result.calls).toBe(0);
});

it('只摘要为腾出空间所需的最早部分，不把全部旧轮次都强制压缩', async () => {
  const history = [group('old', '历史内容'.repeat(600)), group('middle', '近期原文'.repeat(200)), group('recent')];
  const input = estimateInputTokens([context.system, ...history.flatMap(g => g.messages), ...context.current], []);
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '旧段摘要', call: null });
  const result = await compactConversation('', history, config, { ...context,
    budget: { totalTokens: input + 2047, outputTokens: 2048 } });
  expect(result.throughTurnId).toBe('old');
  expect(result.history.map(g => g.turnId)).toEqual(['middle', 'recent']);
  expect(result.calls).toBe(1);
});
