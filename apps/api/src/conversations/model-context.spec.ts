import { expect, it } from 'vitest';
import { getCreationContextBudget } from './model-context.js';
import { ContextBudgetError, estimateInputTokens, inputTokenLimit } from './context-budget.js';

it('生产型号按官网窗口、输入和输出规格配置，应用输出长度单独预留', () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017');
  expect(budget).toMatchObject({ totalTokens: 1048576, maxInputTokens: 1048576, maxOutputTokens: 393216, outputTokens: 4096 });
  expect(budget.limitsSource).toContain('docs.volcengine.com');
  expect(inputTokenLimit(budget)).toBe(1044480);
  expect(budget).toMatchObject({ historyTokens: 8192, recentTokens: 4096, historyBudgetSource: 'aider-history-v1' });
});

it('应用历史软预算可以配置，不修改模型硬上限；近期目标随预算计算', () => {
  const budget = getCreationContextBudget('deepseek-v4-1-flash-261017', '16384');
  expect(budget).toMatchObject({ totalTokens: 1048576, historyTokens: 16384, recentTokens: 8192, historyBudgetSource: 'configured' });
  expect(inputTokenLimit(budget)).toBe(1044480);
  expect(getCreationContextBudget('deepseek-v4-1-flash-261017', '1024').recentTokens).toBe(512);
  expect(getCreationContextBudget('deepseek-v4-1-flash-261017', '  ').historyTokens).toBe(8192);
});

it.each(['0', '512', '2048.5', 'not-a-number', 'Infinity', '1044481'])(
  '拒绝无效应用预算而不是静默忽略配置：%s', value => {
    expect(() => getCreationContextBudget('deepseek-v4-1-flash-261017', value)).toThrow('ARK_AGENT_HISTORY_TOKENS');
  });

it('换成未经核验的型号明确报错，不默默套用32K或其它模型容量', () => {
  expect(() => getCreationContextBudget('unknown-model')).toThrow(ContextBudgetError);
});

it('输入预算取最大输入和窗口扣除输出的较小值', () => {
  expect(inputTokenLimit({ totalTokens: 10000, maxInputTokens: 6000, outputTokens: 1000 })).toBe(6000);
  expect(inputTokenLimit({ totalTokens: 10000, maxInputTokens: 9500, outputTokens: 1000 })).toBe(9000);
  expect(() => inputTokenLimit({ totalTokens: 10000, maxOutputTokens: 500, outputTokens: 1000 })).toThrow(ContextBudgetError);
});

it('英文和汉字采用官方粗估比例，结果明确不是精确分词数量', () => {
  const base = estimateInputTokens([{ role: 'user', content: '' }], []);
  expect(estimateInputTokens([{ role: 'user', content: 'a'.repeat(1000) }], []) - base).toBe(300);
  expect(estimateInputTokens([{ role: 'user', content: '中'.repeat(1000) }], []) - base).toBe(600);
});
