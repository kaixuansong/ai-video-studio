import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AgentChatMessage, AgentToolCall, AgentToolDefinition } from './agent-tools.js';
import type { ModelConfig } from './agent-model.js';
import { buildCreationHistory } from './agent-context.js';
import { buildBudgetedContext, ContextBudgetError, estimateInputTokens, inputTokenLimit, type ContextBudget, type HistoryGroup } from './context-budget.js';
import { compactConversation, summaryMessage, type HistoryContext } from './conversation-summary.js';
import { REFERENCE_IMAGE_SELECT } from './reference-images.service.js';

type Database = Pick<PrismaService, 'conversation' | 'creationTurn'>;
type Turn = { id: string; conversationId: string; createdAt: Date };
const PAGE_SIZE = 50;
const HISTORY_SELECT = {
  id: true, createdAt: true, prompt: true, assistantContent: true, generationPrompt: true, agentDecision: true,
  videoReference: true, firstFrameAssetId: true,
  referenceImage: { select: REFERENCE_IMAGE_SELECT },
  generationTasks: { take: 1, orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, errorMessage: true, asset: { select: { id: true } } } },
} satisfies Prisma.CreationTurnSelect;

// 时间相同仍用ID确定稳定顺序，排除当前轮和未来消息。
function before(turn: Pick<Turn, 'id' | 'createdAt'>): Prisma.CreationTurnWhereInput {
  return { OR: [{ createdAt: { lt: turn.createdAt } }, { createdAt: turn.createdAt, id: { lt: turn.id } }] };
}

/** 每次运行准备一次历史。短对话只有数据库读取，超过预算才额外生成摘要。 */
export async function prepareCreationHistory(prisma: Database, turn: Turn, config: ModelConfig, context: HistoryContext, sourceTurnId?: string) {
  const saved = await prisma.conversation.findUniqueOrThrow({ where: { id: turn.conversationId },
    select: { contextSummary: true, summaryThroughTurnId: true, summaryVersion: true, updatedAt: true } });
  const marker = saved.summaryThroughTurnId ? await prisma.creationTurn.findFirst({
    where: { id: saved.summaryThroughTurnId, conversationId: turn.conversationId }, select: { id: true, createdAt: true },
  }) : null;
  // 恢复较早一轮时，不把后续消息的摘要带回过去，也不覆盖较新的对话摘要。
  const usable = !saved.summaryThroughTurnId || !!marker &&
    (marker.createdAt < turn.createdAt || +marker.createdAt === +turn.createdAt && marker.id < turn.id);
  const afterMarker: Prisma.CreationTurnWhereInput = usable && marker ? { OR: [
    { createdAt: { gt: marker.createdAt } }, { createdAt: marker.createdAt, id: { gt: marker.id } },
  ] } : {};
  const rows: Prisma.CreationTurnGetPayload<{ select: typeof HISTORY_SELECT }>[] = [];
  let cursor: string | undefined;
  while (true) {
    const page = await prisma.creationTurn.findMany({
      where: { conversationId: turn.conversationId, AND: [before(turn), afterMarker] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PAGE_SIZE, select: HISTORY_SELECT,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    cursor = page[page.length - 1]!.id;
  }
  const source = sourceTurnId ? await prisma.creationTurn.findFirst({
    where: { id: sourceTurnId, conversationId: turn.conversationId, AND: [before(turn)] }, select: HISTORY_SELECT,
  }) : null;
  const reference = source ? buildCreationHistory([source], turn.id)[0]! : null;
  // 精确引用属于本次必要信息，先计入预算，再决定哪些旧轮次需要摘要。
  // 不从覆盖序列中删除引用轮次，防止摘要游标跨过未处理的历史。
  const compacted = await compactConversation(usable ? saved.contextSummary ?? '' : '',
    buildCreationHistory(rows, turn.id), config, { ...context, current: withReference(context.current, reference) });
  let version = saved.summaryVersion;
  if (compacted.throughTurnId && usable) {
    const won = await prisma.conversation.updateMany({ where: { id: turn.conversationId, summaryVersion: saved.summaryVersion }, data: {
      contextSummary: compacted.summary, summaryThroughTurnId: compacted.throughTurnId, summaryVersion: { increment: 1 },
      updatedAt: saved.updatedAt, // 摘要不是新消息，不移动左侧历史列表。
    } });
    if (!won.count) throw new ConflictException('对话历史已变化，原始消息已保留，请重新发送。');
    version++;
  }
  return { ...compacted, version, reference, budget: context.budget };
}

function withReference(current: AgentChatMessage[], reference: HistoryGroup | null): AgentChatMessage[] {
  return [...(reference ? [{ role: 'user' as const, content: JSON.stringify({ referencedHistory: reference }) }] : []), ...current];
}

export function buildCreationContext(history: Awaited<ReturnType<typeof prepareCreationHistory>>, system: AgentChatMessage,
  current: AgentChatMessage[], tools: readonly AgentToolDefinition[]) {
  const reference = history.reference;
  const input = withReference(current, reference);
  const summary = summaryMessage(history.summary);
  const recent = history.history.filter(group => group.turnId !== reference?.turnId);
  const result = buildBudgetedContext([system, ...summary], recent, input, tools, history.budget);
  if (result.usage.omittedHistoryTurns) throw new ContextBudgetError('本轮输入或工具结果过长，无法完整保留近期对话，请开启新对话。');
  if (history.budget.historyTokens !== undefined) {
    const tokens = estimateInputTokens([...summary, ...recent.flatMap(group => group.messages)], []);
    Object.assign(result.usage, { historyBudgetTokens: history.budget.historyTokens,
      recentHistoryTargetTokens: history.budget.recentTokens, estimatedHistoryTokens: tokens,
      historyBudgetExceeded: tokens > history.budget.historyTokens, historyBudgetSource: history.budget.historyBudgetSource });
  }
  return { ...result, usage: { ...result.usage, summaryVersion: history.version, summaryCalls: history.calls } };
}

export const READ_CREATION_HISTORY_TOOL: AgentToolDefinition = {
  type: 'function', function: {
    name: 'read_creation_history',
    description: '用户引用旧方案而当前摘要和近期消息缺少细节时，按已知turnId或关键词读取本对话原文。只读，不生成；候选不明确先澄清，一次运行最多读取一次。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      turnId: { type: 'string', description: '上下文提供的真实来源轮次ID，不能猜测。' },
      query: { type: 'string', description: '旧方案的关键词，例如俯拍、白色陶瓷杯；最多100字符。' },
    } },
  },
};

export async function readCreationHistory(prisma: Pick<PrismaService, 'creationTurn'>, turn: Turn, call: AgentToolCall,
  system: AgentChatMessage, current: AgentChatMessage[], tools: readonly AgentToolDefinition[], budget: ContextBudget) {
  const args = JSON.parse(call.function.arguments) as { turnId?: unknown; query?: unknown };
  if (call.type !== 'function' || !call.id.trim() || call.function.name !== 'read_creation_history' ||
      !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 1 ||
      !(typeof args.turnId === 'string' && args.turnId.trim() && args.turnId.length <= 191 ||
        typeof args.query === 'string' && args.query.trim() && args.query.length <= 100)) {
    throw new Error('历史读取参数无效，请提供turnId或query其中之一');
  }
  const query = typeof args.query === 'string' ? args.query.trim() : null;
  const result = { state: 'completed' as const, history: [] as ReturnType<typeof buildCreationHistory>, truncated: false };
  const request: AgentChatMessage = { role: 'assistant', content: null, tool_calls: [call] };
  const feedback = (): AgentChatMessage => ({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
  const limit = inputTokenLimit(budget);
  const rows = await prisma.creationTurn.findMany({
    where: { conversationId: turn.conversationId, AND: [before(turn)],
      ...(query ? { OR: [{ prompt: { contains: query } }, { assistantContent: { contains: query } }, { generationPrompt: { contains: query } }] }
        : { id: (args.turnId as string).trim() }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: query ? 5 : 1, select: HISTORY_SELECT,
  });
  for (const group of buildCreationHistory(rows, turn.id).reverse()) {
    result.history.unshift(group);
    if (estimateInputTokens([system, ...current, request, feedback()], tools) > limit) {
      result.history.shift(); result.truncated = true; break;
    }
  }
  return result;
}
