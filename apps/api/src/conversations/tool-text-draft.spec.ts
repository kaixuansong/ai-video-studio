import { describe, expect, it } from 'vitest';
import { readToolTextDraft } from './tool-text-draft.js';
import type { AgentToolCall } from './agent-tools.js';

function call(name: string, args: string): AgentToolCall {
  return { id: 'call-1', type: 'function', function: { name, arguments: args } };
}

describe('工具参数中的只读文字草稿', () => {
  it.each([
    ['prepare_image', 'imagePrompt'], ['prepare_video', 'prompt'],
    ['generate_video', 'prompt'], ['clarify_video', 'message'],
  ])('%s只展示%s，不泄露其他参数', (name, field) => {
    const args = { prompt: '视频描述', imagePrompt: '静态首帧', message: '追问说明', goalTurnId: '不应展示的ID', intent: 'preview' };
    expect(readToolTextDraft(call(name, JSON.stringify(args)))).toBe(args[field as keyof typeof args]);
  });

  it.each(['prepare_', 'unknown', 'trim_video', '__proto__'])('工具名%s尚未匹配时不猜测字段', name => {
    expect(readToolTextDraft(call(name, '{"prompt":"不能展示","message":"也不能展示"}'))).toBe('');
  });

  it.each(['', '{', '{"prompt":', '{"prompt":null}', '{"prompt":[]}', '{"prompt":{"message":"不能提取嵌套字段"}}', '[{"prompt":"不能提取数组"}]'])('前缀/字段不适合展示时返回空草稿：%s', args => {
    expect(readToolTextDraft(call('prepare_video', args))).toBe('');
  });

  it('逐字符拆分转义、换行、反斜杠和emoji，只追加合法文字，不展示半个代理项', () => {
    const expected = '小狗🐶\n它看着"球"，路径\\旁';
    const json = JSON.stringify({ prompt: expected, goalTurnId: '私有ID' }).replace('🐶', '\\uD83D\\uDC36');
    let previous = '';
    for (let end = 1; end <= json.length; end++) {
      const draft = readToolTextDraft(call('prepare_video', json.slice(0, end)));
      expect(expected.startsWith(draft)).toBe(true);
      expect(draft.startsWith(previous)).toBe(true);
      expect(draft).not.toMatch(/[\uD800-\uDBFF]$/);
      previous = draft;
    }
    expect(previous).toBe(expected);
  });

  it('prompt文本里的伪message字段不被当作顶层字段提取', () => {
    const json = JSON.stringify({ prompt: '画面里写着"message":"伪造说明"', message: '真实追问' });
    expect(readToolTextDraft(call('clarify_video', json))).toBe('真实追问');
  });
});
