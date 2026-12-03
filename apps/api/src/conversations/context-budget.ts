import type { AgentChatMessage, AgentToolDefinition } from './agent-tools.js';

export type ContextBudget = {
  totalTokens: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  outputTokens: number;
  model?: string;
  limitsSource?: string;
  // 应用历史软预算，与整次请求的模型硬上限分开。只用于自动携带的摘要和近期原文。
  historyTokens?: number;
  recentTokens?: number;
  historyBudgetSource?: 'aider-history-v1' | 'configured';
};
export type ContextUsage = {
  estimator: 'deepseek-char-estimate-v1';
  estimatedInputTokens: number;
  inputBudgetTokens: number;
  reservedOutputTokens: number;
  selectedHistoryTurnIds: string[];
  omittedHistoryTurns: number;
  summaryVersion?: number;
  summaryCalls?: number;
  model?: string;
  limitsSource?: string;
  actualInputTokens?: number;
  historyBudgetTokens?: number;
  recentHistoryTargetTokens?: number;
  estimatedHistoryTokens?: number;
  historyBudgetExceeded?: boolean;
  historyBudgetSource?: ContextBudget['historyBudgetSource'];
};
export type HistoryGroup = { turnId: string; messages: AgentChatMessage[] };
export class ContextBudgetError extends Error {}

// DeepSeek官方粗估：英文字符约0.3 Token，中文约0.6 Token。
// https://api-docs.deepseek.com/quick_start/token_usage/
// 整体JSON包含工具定义；其它Unicode字符按UTF8字节保守估算。不是Chat模板的精确分词，实际以usage为准。
export function estimateInputTokens(messages: readonly AgentChatMessage[], tools: readonly AgentToolDefinition[]) {
  let tokens = 0;
  for (const char of JSON.stringify({ messages, tools })) {
    if (char.codePointAt(0)! < 128) tokens += 0.3;
    else if (/\p{Script=Han}/u.test(char)) tokens += 0.6;
    else tokens += Buffer.byteLength(char, 'utf8');
  }
  return Math.ceil(tokens);
}

export function inputTokenLimit(budget: ContextBudget) {
  if (!Number.isInteger(budget.outputTokens) || budget.outputTokens <= 0 ||
      budget.outputTokens >= budget.totalTokens || budget.outputTokens > (budget.maxOutputTokens ?? budget.totalTokens)) {
    throw new ContextBudgetError('输出预留必须符合模型的上下文和最大输出限制。');
  }
  return Math.min(budget.maxInputTokens ?? budget.totalTokens, budget.totalTokens - budget.outputTokens);
}

// history按旧→新传入；current包含当前要求、来源和本轮观察，始终完整保留。
export function buildBudgetedContext(system: AgentChatMessage | AgentChatMessage[], history: HistoryGroup[], current: AgentChatMessage[],
  tools: readonly AgentToolDefinition[], budget: ContextBudget) {
  const inputBudgetTokens = inputTokenLimit(budget);
  const prefix = Array.isArray(system) ? system : [system];
  let messages = [...prefix, ...current];
  let estimatedInputTokens = estimateInputTokens(messages, tools);
  if (estimatedInputTokens > inputBudgetTokens) {
    throw new ContextBudgetError('本次输入或本轮观察过长，无法在预算内完整保留；请缩短输入或开始新对话。');
  }
  const selected: HistoryGroup[] = [];
  // 选择最近的连续完整轮次。不能跳过最近的问题，反而保留更早且可能误导指代的对话。
  for (const group of [...history].reverse()) {
    const candidate = [...prefix, ...group.messages, ...selected.flatMap(item => item.messages), ...current];
    const tokens = estimateInputTokens(candidate, tools);
    if (tokens > inputBudgetTokens) break;
    selected.unshift(group);
    messages = candidate;
    estimatedInputTokens = tokens;
  }
  const usage: ContextUsage = { estimator: 'deepseek-char-estimate-v1', estimatedInputTokens, inputBudgetTokens,
    reservedOutputTokens: budget.outputTokens, selectedHistoryTurnIds: selected.map(item => item.turnId),
    omittedHistoryTurns: history.length - selected.length,
    ...(budget.model ? { model: budget.model, limitsSource: budget.limitsSource } : {}) };
  return { messages, usage };
}
