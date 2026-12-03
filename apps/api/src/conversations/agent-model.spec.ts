import { afterEach, expect, it, vi } from 'vitest';
import { requestAgentModel } from './agent-model.js';
import { ContextBudgetError, estimateInputTokens } from './context-budget.js';
import { getCreationContextBudget } from './model-context.js';
import type { AgentChatMessage } from './agent-tools.js';

const config = { apiKey: 'test', baseUrl: 'https://test.invalid', model: 'deepseek-v4-1-flash-261017',
  contextBudget: getCreationContextBudget('deepseek-v4-1-flash-261017') };
function response(separateUsage = false) {
  const usage = { prompt_tokens: 123, completion_tokens: 3, total_tokens: 126 };
  const chunks = [
    { choices: [{ index: 0, delta: { content: '已收到' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(separateUsage ? {} : { usage }) },
    ...(separateUsage ? [{ choices: [], usage }] : []),
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
}
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])('读取结束块或独立事件中的真实usage：%s', async separateUsage => {
  const fetchMock = vi.fn().mockResolvedValue(response(separateUsage));
  vi.stubGlobal('fetch', fetchMock);
  const reply = await requestAgentModel(config, [{ role: 'user', content: '你好' }], false, undefined, []);
  expect(reply).toMatchObject({ content: '已收到', usage: { promptTokens: 123, completionTokens: 3, totalTokens: 126 } });
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body).max_tokens).toBe(4096);
});

it('长文本符合已核验容量时不再被旧100000字符规则拒绝', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));
  const reply = await requestAgentModel(config, [{ role: 'user', content: '中'.repeat(100001) }], false, undefined, []);
  expect(reply.content).toBe('已收到');
});

it('必要输入超过预算或输出预留越界时，在网络请求前停止', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  const messages: AgentChatMessage[] = [{ role: 'user', content: '本次输入' }];
  const input = estimateInputTokens(messages, []);
  await expect(requestAgentModel({ ...config, contextBudget: { totalTokens: input + 9, outputTokens: 10 } },
    messages, false, undefined, [])).rejects.toBeInstanceOf(ContextBudgetError);
  await expect(requestAgentModel(config, messages, false, undefined, [], 400000)).rejects.toBeInstanceOf(ContextBudgetError);
  expect(fetchMock).not.toHaveBeenCalled();
});
