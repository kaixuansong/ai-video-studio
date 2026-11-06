import { Allow, parse } from 'partial-json';
import type { AgentToolCall } from './agent-tools.js';

// 这里只取“可展示的文字草稿”，不生成AgentDecision，也不授予执行权限。
// 不用正则截JSON：引号、换行、Unicode转义都交给解析库处理。
export function readToolTextDraft(call: AgentToolCall): string {
  const field = ['prepare_image', 'generate_image'].includes(call.function.name) ? 'imagePrompt'
    : ['prepare_video', 'generate_video'].includes(call.function.name) ? 'prompt'
    : call.function.name === 'clarify_video' ? 'message' : null;
  if (!field) return '';
  try {
    // 只允许对象和字符串未结束；解析出的对象绝不用于执行或落库。
    const value: unknown = parse(call.function.arguments, Allow.OBJ | Allow.STR);
    const text = value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)[field] : null;
    // emoji可能以两个Unicode代理项分开抵达，先不展示未配对的高位代理项。
    return typeof text === 'string' ? text.replace(/[\uD800-\uDBFF]$/, '') : '';
  } catch {
    // 当前前缀还无法解析时等待下一块；最终是否合法仍由完整JSON/业务校验判断。
    return '';
  }
}
