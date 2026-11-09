import type { AgentChatMessage, AgentToolDefinition } from './agent-tools.js';

// 应用自己的预算，不是模型厂商公布的上下文窗口。输出额度由请求的max_tokens落实。
export const CREATION_CONTEXT_BUDGET = { totalTokens: 32_000, outputTokens: 4096 } as const;
export type ContextUsage = {
  estimator: 'utf8-half-v1';
  estimatedInputTokens: number;
  inputBudgetTokens: number;
  reservedOutputTokens: number;
  selectedHistoryTurnIds: string[];
  omittedHistoryTurns: number;
};
export type HistoryGroup = { turnId: string; messages: AgentChatMessage[] };
export class ContextBudgetError extends Error {}

// 中文和英文的token比例不同；用UTF8字节/2加消息开销作本地估算，不当作真实用量或严格上界。
// 工具Schema同样消耗上下文，不能只计算聊天正文。以后可在这里换为对应模型的tokenizer。
export function estimateInputTokens(messages: readonly AgentChatMessage[], tools: readonly AgentToolDefinition[]) {
  return Math.ceil(Buffer.byteLength(JSON.stringify({ messages, tools }), 'utf8') / 2) + messages.length * 8 + 128;
}

// history按旧→新传入；current包含当前要求、来源和本轮观察，始终完整保留。
export function buildBudgetedContext(system: AgentChatMessage, history: HistoryGroup[], current: AgentChatMessage[],
  tools: readonly AgentToolDefinition[], budget: { totalTokens: number; outputTokens: number } = CREATION_CONTEXT_BUDGET) {
  const inputBudgetTokens = budget.totalTokens - budget.outputTokens;
  let messages = [system, ...current];
  let estimatedInputTokens = estimateInputTokens(messages, tools);
  if (estimatedInputTokens > inputBudgetTokens) {
    throw new ContextBudgetError('当前任务要求或本轮观察过长，无法在预算内完整保留；请缩短要求或开始新任务。');
  }
  const selected: HistoryGroup[] = [];
  // 选择最近的连续完整轮次。不能跳过最近的问题，反而保留更早且可能误导指代的对话。
  for (const group of [...history].reverse()) {
    const candidate = [system, ...group.messages, ...selected.flatMap(item => item.messages), ...current];
    const tokens = estimateInputTokens(candidate, tools);
    if (tokens > inputBudgetTokens) break;
    selected.unshift(group);
    messages = candidate;
    estimatedInputTokens = tokens;
  }
  const usage: ContextUsage = { estimator: 'utf8-half-v1', estimatedInputTokens, inputBudgetTokens,
    reservedOutputTokens: budget.outputTokens, selectedHistoryTurnIds: selected.map(item => item.turnId),
    omittedHistoryTurns: history.length - selected.length };
  return { messages, usage };
}
