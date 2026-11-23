import { expect, it, vi } from 'vitest';
import { buildCreationContext, readCreationHistory } from './creation-context.js';
import { applyTaskUpdate } from './task-brief.js';
import { ContextBudgetError } from './context-budget.js';
import type { AgentChatMessage } from './agent-tools.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('./reference-images.service.js', () => ({ REFERENCE_IMAGE_SELECT: { turnId: true } }));

const turn = { id: 'now', conversationId: 'conversation', createdAt: new Date() };
const system: AgentChatMessage = { role: 'system', content: '系统规则' };
const current: AgentChatMessage[] = [{ role: 'user', content: '把杯子换成白瓷杯' }];
const brief = applyTaskUpdate(null, { mode: 'new', goal: { text: '拿铁视频', sourceTurnId: 'root' }, changes: [] }, 'root');
const row = (id: string, text = id) => ({ id, prompt: text, assistantContent: '已整理方案',
  generationPrompt: '窗边拿铁的具体方案', agentDecision: { taskBrief: brief } });
const historyCall = { id: 'history-call', type: 'function' as const,
  function: { name: 'read_creation_history', arguments: '{}' } };
function database() {
  const findMany = vi.fn();
  const prisma = { creationTurn: { findMany } } as unknown as Parameters<typeof buildCreationContext>[0];
  return { prisma, findMany };
}

it('首次只读取轻量近期窗口，保留原回复及方案，不自动分页加载旧任务', async () => {
  const { prisma, findMany } = database();
  findMany.mockResolvedValueOnce([row('recent')]);
  const result = await buildCreationContext(prisma, turn, system, current, []);
  expect(findMany).toHaveBeenCalledOnce();
  expect(findMany.mock.calls[0]![0]).toMatchObject({
    take: 4, where: { conversationId: 'conversation', id: { not: 'now' } },
    select: { generationPrompt: true },
  });
  expect(result.messages[1]!.content).toContain('窗边拿铁的具体方案');
  expect(result.messages[2]).toEqual({ role: 'assistant', content: '已整理方案' });
});

it('模型请求后才读取同任务旧历史，可超过12轮，按游标分页及时间顺序返回', async () => {
  const { prisma, findMany } = database();
  const rows = Array.from({ length: 40 }, (_, index) => row(`t${40 - index}`));
  findMany.mockResolvedValueOnce(rows.slice(0, 20))
    .mockResolvedValueOnce(rows.slice(20))
    .mockResolvedValueOnce([]);
  const result = await readCreationHistory(prisma, turn, brief, undefined, historyCall, system, current, [], ['recent']);
  expect(result.history.map(group => group.turnId)).toEqual(rows.map(item => item.id).reverse());
  expect(findMany.mock.calls[0]![0]).toMatchObject({ take: 20, where: {
    conversationId: 'conversation', id: { notIn: ['now', 'recent'] },
    OR: [{ id: 'root' }, { agentDecision: { path: '$.taskBrief.rootTurnId', equals: 'root' } }],
  } });
  expect(findMany.mock.calls[1]![0]).toMatchObject({ cursor: { id: 't21' }, skip: 1 });
  expect(result.truncated).toBe(false);
});

it('历史子预算满后停止读更早轮次，保留当前工具请求和结果', async () => {
  const { prisma, findMany } = database();
  findMany.mockResolvedValueOnce([row('recent'), row('old', '旧讨论'.repeat(6000))]);
  const call = { id: 'read', type: 'function' as const, function: { name: 'understand_video', arguments: '{}' } };
  const observed: AgentChatMessage[] = [...current, { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'read', content: '实际视频观察' }];
  const result = await readCreationHistory(prisma, turn, brief, undefined, historyCall, system, observed, [], []);
  expect(findMany).toHaveBeenCalledOnce();
  expect(result.history.map(group => group.turnId)).toEqual(['recent']);
  expect(result.truncated).toBe(true);
  expect(observed[2]).toEqual({ role: 'tool', tool_call_id: 'read', content: '实际视频观察' });
});

it('明确引用没有任务记忆的旧轮次也会按来源补充，必要内容超限时不读取历史', async () => {
  const { prisma, findMany } = database();
  findMany.mockResolvedValueOnce([row('source')]);
  const result = await readCreationHistory(prisma, turn, null, 'source', historyCall, system, current, [], []);
  expect(findMany.mock.calls[0]![0].where.OR).toEqual([{ id: 'source' }]);
  expect(result.history.map(group => group.turnId)).toEqual(['source']);
  findMany.mockClear();
  await expect(buildCreationContext(prisma, turn, system,
    [{ role: 'user', content: '超长要求'.repeat(20_000) }], [])).rejects.toThrow(ContextBudgetError);
  expect(findMany).not.toHaveBeenCalled();
});

it('模型不能在工具参数中指定别的任务或扩大读取范围', async () => {
  const { prisma, findMany } = database();
  const call = { ...historyCall, function: { ...historyCall.function, arguments: '{"rootTurnId":"other"}' } };
  await expect(readCreationHistory(prisma, turn, brief, undefined, call, system, current, [], []))
    .rejects.toThrow('历史读取工具参数或来源无效');
  expect(findMany).not.toHaveBeenCalled();
});
