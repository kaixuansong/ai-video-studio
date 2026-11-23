import type { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AgentChatMessage, AgentToolCall, AgentToolDefinition } from './agent-tools.js';
import { buildCreationHistory } from './agent-context.js';
import { buildBudgetedContext, CREATION_CONTEXT_BUDGET, estimateInputTokens, type HistoryGroup } from './context-budget.js';
import type { TaskBrief } from './task-brief.js';
import { REFERENCE_IMAGE_SELECT } from './reference-images.service.js';

// 首次决策只带近期窗口。较早历史必须由模型明确请求读取。
const RECENT_TURNS = 4;
const PAGE_SIZE = 20;
const RECENT_TOKENS = 2000;
const HISTORY_TOKENS = 8000;
const HISTORY_SELECT = {
  id: true, prompt: true, assistantContent: true, generationPrompt: true, agentDecision: true,
  videoReference: true, firstFrameAssetId: true,
  referenceImage: { select: REFERENCE_IMAGE_SELECT },
  generationTasks: { take: 1, orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, errorMessage: true, asset: { select: { id: true } } } },
} satisfies Prisma.CreationTurnSelect;

/** 首次和后续决策都只自动携带轻量近期历史，不能根据旧任务根自动扩展。 */
export async function buildCreationContext(
  prisma: Pick<PrismaService, 'creationTurn'>,
  turn: { id: string; conversationId: string; createdAt: Date },
  system: AgentChatMessage,
  current: AgentChatMessage[],
  tools: readonly AgentToolDefinition[],
) {
  // 先验证必要上下文；不能通过增加历史额度掩盖当前输入本身超限。
  const base = buildBudgetedContext(system, [], current, tools);
  const budget = { ...CREATION_CONTEXT_BUDGET, totalTokens: Math.min(CREATION_CONTEXT_BUDGET.totalTokens,
    base.usage.estimatedInputTokens + RECENT_TOKENS + CREATION_CONTEXT_BUDGET.outputTokens) };
  const where: Prisma.CreationTurnWhereInput = {
    conversationId: turn.conversationId, id: { not: turn.id }, createdAt: { lte: turn.createdAt },
  };
  const orderBy: Prisma.CreationTurnOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];
  const history = await prisma.creationTurn.findMany({ where, orderBy, take: RECENT_TURNS, select: HISTORY_SELECT });
  return buildBudgetedContext(system, buildCreationHistory(history, turn.id), current, tools, budget);
}

export const READ_CREATION_HISTORY_TOOL: AgentToolDefinition = {
  type: 'function', function: {
    name: 'read_creation_history',
    description: '仅当用户正在延续原任务、当前记忆和近期消息不足，需要查旧方案或更早细节时读取历史。新创作目标不要调用。只读当前绑定任务或明确引用的来源，不查其他对话、不生成，一次执行最多读取一次。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

/** 只读数据库；范围由应用绑定，模型不能提供任意任务ID或扩大读取范围。 */
export async function readCreationHistory(
  prisma: Pick<PrismaService, 'creationTurn'>,
  turn: { id: string; conversationId: string; createdAt: Date },
  brief: TaskBrief | null,
  sourceTurnId: string | undefined,
  call: AgentToolCall,
  system: AgentChatMessage,
  current: AgentChatMessage[],
  tools: readonly AgentToolDefinition[],
  recentTurnIds: string[],
) {
  const args: unknown = JSON.parse(call.function.arguments);
  if (call.type !== 'function' || !call.id.trim() || call.function.name !== 'read_creation_history' ||
      !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length || (!brief && !sourceTurnId)) {
    throw new Error('历史读取工具参数或来源无效');
  }
  const result = { state: 'completed' as const, rootTurnId: brief?.rootTurnId ?? null,
    sourceTurnId: sourceTurnId ?? null, history: [] as HistoryGroup[], truncated: false };
  const request: AgentChatMessage = { role: 'assistant', content: null, tool_calls: [call] };
  const feedback = (value: typeof result): AgentChatMessage => ({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(value) });
  const base = estimateInputTokens([system, ...current, request, feedback(result)], tools);
  const inputLimit = Math.min(CREATION_CONTEXT_BUDGET.totalTokens - CREATION_CONTEXT_BUDGET.outputTokens, base + HISTORY_TOKENS);

  const related: Prisma.CreationTurnWhereInput[] = [];
  if (brief) related.push({ id: brief.rootTurnId },
    { agentDecision: { path: '$.taskBrief.rootTurnId', equals: brief.rootTurnId } });
  if (sourceTurnId) related.push({ id: sourceTurnId });
  const where: Prisma.CreationTurnWhereInput = {
    conversationId: turn.conversationId, id: { notIn: [turn.id, ...recentTurnIds] },
    createdAt: { lte: turn.createdAt }, OR: related,
  };
  let cursor: string | undefined;
  while (true) {
    const page = await prisma.creationTurn.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PAGE_SIZE, select: HISTORY_SELECT,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    // buildCreationHistory恢复时间顺序后，再由新到旧试放，保持整轮完整。
    for (const group of buildCreationHistory(page, turn.id).reverse()) {
      const candidate = { ...result, history: [group, ...result.history] };
      if (estimateInputTokens([system, ...current, request, feedback(candidate)], tools) > inputLimit) {
        result.truncated = true;
        return result;
      }
      result.history.unshift(group);
    }
    if (page.length < PAGE_SIZE) return result;
    cursor = page[page.length - 1]!.id;
  }
}
