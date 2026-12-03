import { beforeEach, expect, it, vi } from 'vitest';
import { buildCreationContext, prepareCreationHistory, readCreationHistory } from './creation-context.js';
import { requestAgentModel } from './agent-model.js';
import { ContextBudgetError } from './context-budget.js';
import type { AgentChatMessage } from './agent-tools.js';
import { getCreationContextBudget } from './model-context.js';

vi.mock('./agent-model.js', () => ({ requestAgentModel: vi.fn() }));
vi.mock('./reference-images.service.js', () => ({ REFERENCE_IMAGE_SELECT: { turnId: true } }));
const config = { apiKey: 'test', baseUrl: 'https://test.invalid', model: 'test-model' };
const turn = { id: 'now', conversationId: 'conversation', createdAt: new Date('2026-11-29') };
const system: AgentChatMessage = { role: 'system', content: '系统规则' };
const current: AgentChatMessage[] = [{ role: 'user', content: '把杯子换成白瓷杯' }];
const budget = { totalTokens: 100000, outputTokens: 1024 };
const historyContext = { system, current, tools: [], budget };
const smallContext = { ...historyContext, budget: { totalTokens: 4500, outputTokens: 2048 } };
const row = (id: string, prompt = id) => ({ id, createdAt: new Date('2026-11-28'), prompt,
  assistantContent: '已整理方案', generationPrompt: '窗边拿铁的具体方案', agentDecision: null });
const call = (args: object) => ({ id: 'read', type: 'function' as const,
  function: { name: 'read_creation_history', arguments: JSON.stringify(args) } });
function database() {
  const saved = { contextSummary: null as string | null, summaryThroughTurnId: null as string | null,
    summaryVersion: 0, updatedAt: new Date('2026-11-28') };
  const db = { conversation: { findUniqueOrThrow: vi.fn(async () => saved), updateMany: vi.fn(async () => ({ count: 1 })) },
    creationTurn: { findMany: vi.fn(async (): Promise<ReturnType<typeof row>[]> => []),
      findFirst: vi.fn(async (): Promise<ReturnType<typeof row> | null> => null) } };
  return { db, saved, prisma: db as unknown as Parameters<typeof prepareCreationHistory>[0] };
}
beforeEach(() => vi.resetAllMocks());

it('分页读取未被摘要覆盖的历史，超过4轮仍按原文保留且不额外请求模型', async () => {
  const { db, prisma } = database();
  const rows = Array.from({ length: 55 }, (_, i) => row(`t${55 - i}`));
  db.creationTurn.findMany.mockResolvedValueOnce(rows.slice(0, 50)).mockResolvedValueOnce(rows.slice(50));
  const history = await prepareCreationHistory(prisma, turn, config, historyContext);
  const context = buildCreationContext(history, system, current, []);
  expect(context.usage.selectedHistoryTurnIds).toHaveLength(55);
  expect(context.messages.at(-1)).toEqual(current[0]);
  expect(db.creationTurn.findMany.mock.calls[1]).toMatchObject([{ cursor: { id: 't6' }, skip: 1 }]);
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('读取已保存摘要只查询覆盖位置之后的消息，摘要放在近期原文之前', async () => {
  const { db, saved, prisma } = database();
  Object.assign(saved, { contextSummary: '不要文字，白色背景。', summaryThroughTurnId: 'covered', summaryVersion: 2 });
  db.creationTurn.findFirst.mockResolvedValueOnce(row('covered'));
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent')]);
  const history = await prepareCreationHistory(prisma, turn, config, historyContext);
  const context = buildCreationContext(history, system, current, []);
  expect(context.messages[1]!.content).toContain('不要文字，白色背景');
  expect(context.messages[2]!.content).toContain('窗边拿铁');
  expect(db.creationTurn.findMany.mock.calls[0]).toMatchObject([{ where: { conversationId: 'conversation', AND: [
    { OR: [{ createdAt: { lt: turn.createdAt } }, { createdAt: turn.createdAt, id: { lt: 'now' } }] },
    { OR: [{ createdAt: { gt: row('covered').createdAt } }, { createdAt: row('covered').createdAt, id: { gt: 'covered' } }] },
  ] } }]);
});

it('更新摘要与覆盖位置一起保存，并发版本不匹配时拒绝覆盖', async () => {
  const { db, saved, prisma } = database();
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent'), row('old', '旧方案'.repeat(1500))]);
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '拿铁方案，用户不要文字。', call: null });
  const history = await prepareCreationHistory(prisma, turn, config, smallContext);
  expect(history.history.map(g => g.turnId)).toEqual(['recent']);
  expect(db.conversation.updateMany).toHaveBeenCalledWith({ where: { id: 'conversation', summaryVersion: 0 }, data: {
    contextSummary: '拿铁方案，用户不要文字。', summaryThroughTurnId: 'old', summaryVersion: { increment: 1 }, updatedAt: saved.updatedAt,
  } });
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent'), row('old', '旧方案'.repeat(1500))]);
  db.conversation.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(prepareCreationHistory(prisma, turn, config, smallContext)).rejects.toThrow('对话历史已变化');
});

it('明确引用已摘要的旧轮次时直接补充原文，不要求模型再查询，近期同来源不重复', async () => {
  const { db, prisma } = database();
  db.creationTurn.findMany.mockResolvedValueOnce([row('source')]);
  db.creationTurn.findFirst.mockResolvedValueOnce(row('source', '原始俯拍方案'));
  const history = await prepareCreationHistory(prisma, turn, config, historyContext, 'source');
  const context = buildCreationContext(history, system, current, []);
  expect(context.messages.filter(m => m.content?.includes('原始俯拍方案'))).toHaveLength(1);
  expect(context.usage.selectedHistoryTurnIds).toEqual([]);
  expect(db.creationTurn.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'source', conversationId: 'conversation' }) }));
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('引用范围之外的旧记录不会因摘要游标被跳过，仍按精确ID独立回查', async () => {
  const { db, saved, prisma } = database();
  Object.assign(saved, { contextSummary: '较早讨论过俯拍。', summaryThroughTurnId: 'covered', summaryVersion: 1 });
  db.creationTurn.findFirst.mockResolvedValueOnce(row('covered')).mockResolvedValueOnce(row('source', '俯拍原始方案与细节'));
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent')]);
  const history = await prepareCreationHistory(prisma, turn, config, historyContext, 'source');
  const context = buildCreationContext(history, system, current, []);
  expect(context.messages[1]!.content).toContain('较早讨论过俯拍');
  expect(context.messages.some(m => m.content?.includes('俯拍原始方案与细节'))).toBe(true);
  expect(context.messages.at(-1)).toEqual(current[0]);
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('恢复早期轮次不使用包含未来消息的摘要，也不覆盖较新的摘要', async () => {
  const { db, saved, prisma } = database();
  Object.assign(saved, { contextSummary: '未来方案', summaryThroughTurnId: 'future' });
  db.creationTurn.findFirst.mockResolvedValueOnce({ ...row('future'), createdAt: new Date('2026-12-01') });
  const history = await prepareCreationHistory(prisma, turn, config, historyContext);
  expect(history.summary).toBe(''); expect(db.conversation.updateMany).not.toHaveBeenCalled();
});

it('摘要失败不保存新位置或删除原文；当前输入超限也不静默丢弃', async () => {
  const { db, prisma } = database();
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent'), row('old', '旧方案'.repeat(1500))]);
  vi.mocked(requestAgentModel).mockRejectedValue(new Error('摘要超时'));
  await expect(prepareCreationHistory(prisma, turn, config, smallContext)).rejects.toThrow('摘要超时');
  expect(db.conversation.updateMany).not.toHaveBeenCalled();
  expect(db.creationTurn).not.toHaveProperty('delete');
  const history = { summary: '', history: [], version: 0, calls: 0, throughTurnId: null, reference: null, budget: smallContext.budget };
  expect(() => buildCreationContext(history, system, [{ role: 'user', content: '超长'.repeat(30000) }], []))
    .toThrow(ContextBudgetError);
});

it.each([{ turnId: 'old' }, { query: '俯拍' }])('按ID或关键词回查时始终限定当前对话并保留完整原文：%j', async args => {
  const { db, prisma } = database(); db.creationTurn.findMany.mockResolvedValueOnce([row('old')]);
  const result = await readCreationHistory(prisma, turn, call(args), system, current, [], budget);
  expect(result.history[0]!.messages[1]!.content).toBe('已整理方案');
  expect(db.creationTurn.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ conversationId: 'conversation' }) }));
});

it.each([{}, { rootTurnId: 'other' }, { turnId: 'old', query: '俯拍' }, { query: ' ' }])('拒绝空参数或任意任务范围：%j', async args => {
  const { db, prisma } = database();
  await expect(readCreationHistory(prisma, turn, call(args), system, current, [], budget)).rejects.toThrow('历史读取参数无效');
  expect(db.creationTurn.findMany).not.toHaveBeenCalled();
});

it('明确引用的完整原文先占用必要空间，超限不能先写摘要游标', async () => {
  const { db, prisma } = database();
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent')]);
  db.creationTurn.findFirst.mockResolvedValueOnce(row('source', '很长的引用'.repeat(5000)));
  await expect(prepareCreationHistory(prisma, turn, config, smallContext, 'source')).rejects.toThrow(ContextBudgetError);
  expect(db.conversation.updateMany).not.toHaveBeenCalled();
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('回查原文也使用当前型号的剩余预算，放不下的完整轮次不强塞或截半条', async () => {
  const { db, prisma } = database();
  db.creationTurn.findMany.mockResolvedValueOnce([row('old', '很长的历史'.repeat(2000))]);
  const result = await readCreationHistory(prisma, turn, call({ turnId: 'old' }), system, current, [], smallContext.budget);
  expect(result).toEqual({ state: 'completed', history: [], truncated: true });
});

it('记录最近完整轮次超过软预算的例外，不静默裁掉原文', async () => {
  const { db, prisma } = database();
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent', '长方案内容'.repeat(4000))]);
  const history = await prepareCreationHistory(prisma, turn, config, { ...historyContext, budget });
  const context = buildCreationContext(history, system, current, []);
  expect(context.usage).toMatchObject({ historyBudgetTokens: 8192, historyBudgetExceeded: true,
    selectedHistoryTurnIds: ['recent'], omittedHistoryTurns: 0 });
  expect(context.usage.estimatedHistoryTokens).toBeGreaterThan(8192);
  expect(context.messages.some(message => message.content?.includes('长方案内容'.repeat(4000)))).toBe(true);
  expect(requestAgentModel).not.toHaveBeenCalled();
});

it('软预算只限制历史，不把系统规则、工具或本次需求误当8K历史', async () => {
  const { db, prisma } = database();
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  const current: AgentChatMessage[] = [{ role: 'user', content: '本次需求'.repeat(4000) }];
  db.creationTurn.findMany.mockResolvedValueOnce([row('recent'), row('old')]);
  const history = await prepareCreationHistory(prisma, turn, config, { ...historyContext, current, budget });
  const context = buildCreationContext(history, system, current, []);
  expect(context.usage.historyBudgetExceeded).toBe(false);
  expect(context.usage.estimatedInputTokens).toBeGreaterThan(8192);
  expect(context.messages.at(-1)).toEqual(current[0]);
  expect(requestAgentModel).not.toHaveBeenCalled();
});
