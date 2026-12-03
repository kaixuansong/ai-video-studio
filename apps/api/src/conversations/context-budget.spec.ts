import { expect, it } from 'vitest';
import { buildBudgetedContext, ContextBudgetError, estimateInputTokens } from './context-budget.js';
import { buildCreationHistory } from './agent-context.js';
import type { AgentChatMessage, AgentToolDefinition } from './agent-tools.js';

const system: AgentChatMessage = { role: 'system', content: '规则' };
const current: AgentChatMessage[] = [{ role: 'user', content: '{"prompt":"换成白杯，咖啡视频不要硬广告"}' }];
const group = (turnId: string, content: string) => ({ turnId, messages: [{ role: 'user' as const, content }] });

it('预算只容纳近期完整轮次，当前要求完整保留且顺序不变', () => {
  const recent = group('recent', '近期补充');
  const older = group('older', '很长的旧方案'.repeat(100));
  const tokens = estimateInputTokens([system, ...recent.messages, ...current], []);
  const result = buildBudgetedContext(system, [older, recent], current, [], { totalTokens: tokens + 100, outputTokens: 100 });
  expect(result.messages).toEqual([system, ...recent.messages, ...current]);
  expect(result.usage).toMatchObject({ selectedHistoryTurnIds: ['recent'], omittedHistoryTurns: 1, reservedOutputTokens: 100 });
  expect(result.usage.estimatedInputTokens).toBeLessThanOrEqual(result.usage.inputBudgetTokens);
  expect(older.messages[0]!.content).toBe('很长的旧方案'.repeat(100));
});

it('工具定义计入输入预算，输出预留不能被历史占用', () => {
  const recent = group('recent', '近期方案'.repeat(30));
  const tools: AgentToolDefinition[] = [{ type: 'function', function: { name: 'prepare_video',
    description: '说明'.repeat(100), parameters: { type: 'object' } } }];
  const baseTokens = estimateInputTokens([system, ...current], tools);
  const result = buildBudgetedContext(system, [recent], current, tools, { totalTokens: baseTokens + 500, outputTokens: 500 });
  expect(result.usage.selectedHistoryTurnIds).toEqual([]);
  expect(estimateInputTokens([system, ...current], tools)).toBeGreaterThan(estimateInputTokens([system, ...current], []));
});

it('本轮观察增加后重新选择旧历史，不切断工具请求和回执', () => {
  const recent = group('recent', '旧聊天'.repeat(40));
  const call = { id: 'look', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"杯子是什么颜色？"}' } };
  const observed: AgentChatMessage[] = [...current, { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'look', content: '真实观察：白色陶瓷杯。'.repeat(30) }];
  const tokens = estimateInputTokens([system, ...observed], []);
  const budget = { totalTokens: tokens + 100, outputTokens: 100 };
  expect(buildBudgetedContext(system, [recent], current, [], budget).usage.selectedHistoryTurnIds).toEqual(['recent']);
  const next = buildBudgetedContext(system, [recent], observed, [], budget);
  expect(next.usage.selectedHistoryTurnIds).toEqual([]);
  expect(next.messages).toEqual([system, ...observed]);
  expect(call.function.arguments).toBe('{"question":"杯子是什么颜色？"}');
});

it('必要信息超过预算时停止，不截短用户输入或任务要求', () => {
  const input = estimateInputTokens([system, ...current], []);
  expect(() => buildBudgetedContext(system, [], current, [], { totalTokens: input + 49, outputTokens: 50 }))
    .toThrow(ContextBudgetError);
});

it('历史按整轮组织，当前输入不重复，观察请求和结果一起出现', () => {
  const call = { id: 'read', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"是什么？"}' } };
  const groups = buildCreationHistory([
    { id: 'now', prompt: '当前输入', assistantContent: null, agentDecision: null },
    { id: 'old', prompt: '看这张图', assistantContent: '这是白杯', agentDecision: { imageObservation: {
      state: 'completed', call, assetId: 'image', question: '是什么？', content: '白色杯子',
    } } },
  ], 'now');
  expect(groups.map(item => item.turnId)).toEqual(['old']);
  expect(groups[0]!.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  expect(groups[0]!.messages[1]!.tool_calls).toEqual([call]);
  expect(groups[0]!.messages[2]!.tool_call_id).toBe('read');
});
