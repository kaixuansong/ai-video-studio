import { BadGatewayException } from '@nestjs/common';
import { spendCredit } from '../auth/credits.js';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { AGENT_TOOLS, type AgentChatMessage, type AgentToolCall, type AgentToolDefinition } from './agent-tools.js';
import { readToolTextDraft } from './tool-text-draft.js';
import { ContextBudgetError, estimateInputTokens, inputTokenLimit, type ContextBudget } from './context-budget.js';

export type ModelConfig = { apiKey: string; baseUrl: string; model: string; contextBudget?: ContextBudget };
type ModelUsage = { promptTokens: number; completionTokens: number; totalTokens: number };

// 只负责HTTP/SSE协议，不执行工具。正文可实时展示，但完整接收后业务代码才有机会执行。
export async function requestAgentModel(
  config: ModelConfig,
  messages: AgentChatMessage[],
  allowTools: boolean,
  onTextDelta?: (text: string) => void | Promise<void>,
  // 按当前页面能力提供工具。编辑器不能看到创建页的付费生成工具。
  toolDefinitions: readonly AgentToolDefinition[] = AGENT_TOOLS,
  maxOutputTokens?: number,
): Promise<{ content: string; call: AgentToolCall | null; usage?: ModelUsage }> {
  maxOutputTokens ??= config.contextBudget?.outputTokens;
  if (config.contextBudget && estimateInputTokens(messages, toolDefinitions) >
      inputTokenLimit({ ...config.contextBudget, outputTokens: maxOutputTokens! })) {
    throw new ContextBudgetError('模型输入超过当前型号的可用额度，本次未请求模型。');
  }
  let response: Response;
  await spendCredit('model');
  try {
    response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model, messages, stream: true,
        tools: toolDefinitions,
        // 结果总结阶段禁止继续请求工具，避免自动追加付费任务。
        tool_choice: allowTools ? 'auto' : 'none',
        thinking: { type: 'disabled' },
        ...(maxOutputTokens !== undefined ? { max_tokens: maxOutputTokens } : {}),
      }),
      // 与浏览器的连接分离；关闭页面不会撤销后端已经获准的提交。
      signal: AbortSignal.timeout(120_000),
    });
  } catch { throw new BadGatewayException('文本模型连接失败或超时'); }
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel().catch(() => undefined);
    throw new BadGatewayException(`文本模型请求失败或流格式错误：${response.status}`);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ onError: 'terminate' })).getReader();
  let content = '';
  let call: AgentToolCall | null = null;
  let finishReason: string | null = null;
  let receivedDone = false;
  let usage: ModelUsage | undefined;
  let toolText = '';
  let displaySource: 'content' | 'tool' | null = null;
  // 模型既可能先说一句content再给工具，也可能只给工具；两种文字之间分段显示。
  const sendText = async (source: 'content' | 'tool', text: string) => {
    if (!text) return;
    await onTextDelta?.((displaySource && displaySource !== source ? '\n\n' : '') + text);
    displaySource = source;
  };
  try {
    while (true) {
      const { value: event, done } = await reader.read();
      if (done) break;
      if (event.data.trim() === '[DONE]') { receivedDone = true; break; }
      const chunk = JSON.parse(event.data);
      if (!chunk || chunk.error || !Array.isArray(chunk.choices)) throw new Error('响应格式错误');
      if (chunk.usage && ['prompt_tokens', 'completion_tokens', 'total_tokens'].every(key => Number.isInteger(chunk.usage[key]) && chunk.usage[key] >= 0)) {
        usage = { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens, totalTokens: chunk.usage.total_tokens };
      }
      if (!chunk.choices.length) continue; // 兼容末尾usage事件。
      if (chunk.choices.length !== 1 || (chunk.choices[0].index != null && chunk.choices[0].index !== 0)) {
        throw new Error('不支持多个候选回复');
      }
      const choice = chunk.choices[0];
      if (finishReason !== null) throw new Error('结束标记之后仍有正文');
      const delta = choice.delta;
      if (delta?.content != null) {
        if (typeof delta.content !== 'string') throw new Error('正文格式错误');
        content += delta.content;
        if (content.length > 8000) throw new Error('回复过长');
        // content仍原样增量转发，并保留全文供结束后的校验/保存。
        await sendText('content', delta.content);
      }
      if (delta?.tool_calls != null) {
        if (!allowTools || !Array.isArray(delta.tool_calls)) throw new Error('非预期工具调用');
        for (const part of delta.tool_calls) {
          // 一轮最多一个动作：即便模型返回多个，也在任何执行之前整体拒绝。
          if (!part || part.index !== 0) throw new Error('一轮只允许一个工具调用');
          call ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (part.id != null) {
            if (typeof part.id !== 'string' || (call.id && call.id !== part.id)) throw new Error('工具ID不一致');
            call.id = part.id;
          }
          if (part.type != null && part.type !== 'function') throw new Error('工具类型错误');
          // name/arguments可以分散在多条delta里，不能对半截arguments做JSON.parse。
          for (const key of ['name', 'arguments'] as const) {
            const value = part.function?.[key];
            if (value != null) {
              if (typeof value !== 'string') throw new Error('工具参数片段错误');
              call.function[key] += value;
            }
          }
        }
      }
      if (call && (call.id.length > 200 ||
          call.function.name.length > 100 || call.function.arguments.length > 20_000)) throw new Error('回复过长');
      if (call && onTextDelta) {
        // 工具-only回复没有delta.content。只展示约定字段的新增文字，不发送JSON/ID。
        const draft = readToolTextDraft(call);
        if (draft.length > toolText.length && draft.startsWith(toolText)) {
          await sendText('tool', draft.slice(toolText.length));
          toolText = draft;
        }
      }
      if (choice.finish_reason != null) finishReason = choice.finish_reason;
    }
  } catch { throw new BadGatewayException('模型工具调用流异常，本次没有执行新动作'); }
  finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (!receivedDone || finishReason !== (call ? 'tool_calls' : 'stop')) {
    throw new BadGatewayException('模型回复未完整结束，本次没有执行新动作');
  }
  if (!call && !content.trim()) throw new BadGatewayException('模型没有返回有效回复');
  return { content: content.trim(), call, ...(usage ? { usage } : {}) };
}
