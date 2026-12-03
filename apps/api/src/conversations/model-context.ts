import { ContextBudgetError, inputTokenLimit, type ContextBudget } from './context-budget.js';

// 核验日期：2026-11-29。固定版本的规格集中维护；换型号必须先核对来源，不能沿用旧容量。
// https://docs.volcengine.com/docs/ark/model-list?lang=zh
const VERIFIED_MODELS: Record<string, { contextWindow: number; maxInput: number; maxOutput: number }> = {
  'deepseek-v4-1-flash-261017': { contextWindow: 1024 * 1024, maxInput: 1024 * 1024, maxOutput: 384 * 1024 },
};

// 产品输出长度：创作回复短文本/工具参数，摘要为精简交接说明；不是模型官方容量。
export const CREATION_REPLY_TOKENS = 4096;
export const SUMMARY_REPLY_TOKENS = 1024;

export function getCreationContextBudget(model: string, configuredHistoryTokens?: string): ContextBudget {
  const limits = VERIFIED_MODELS[model];
  if (!limits) throw new ContextBudgetError(`尚未核验模型 ${model} 的上下文规格，请按官网补充型号配置，不能套用旧模型预算。`);
  const budget: ContextBudget = { model, totalTokens: limits.contextWindow, maxInputTokens: limits.maxInput, maxOutputTokens: limits.maxOutput,
    outputTokens: Math.min(CREATION_REPLY_TOKENS, limits.maxOutput),
    limitsSource: 'https://docs.volcengine.com/docs/ark/model-list?lang=zh' };
  // 参考Aider的聊天历史软预算：输入容量的1/16，最小1K、最大8K。
  // https://github.com/Aider-AI/aider/blob/main/aider/models.py
  // 近期原文目标为历史预算的一半，参考history.py；均为工程起点，不是本项目实测最优值。
  const configured = configuredHistoryTokens?.trim();
  const historyTokens = configured ? Number(configured) : Math.min(Math.max(Math.floor(limits.maxInput / 16), 1024), 8192);
  if (!Number.isSafeInteger(historyTokens) || historyTokens < 1024 || historyTokens > inputTokenLimit(budget)) {
    throw new ContextBudgetError('ARK_AGENT_HISTORY_TOKENS必须为至少1024且不超过模型可用输入的整数。');
  }
  return { ...budget, historyTokens, recentTokens: Math.floor(historyTokens / 2),
    historyBudgetSource: configured ? 'configured' : 'aider-history-v1' };
}
