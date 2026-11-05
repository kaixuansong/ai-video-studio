// 模型负责选择下一步；这份数据本身不是执行授权。
export type AgentAction = 'reply' | 'prepare_video' | 'generate_video' | 'prepare_image';
export type AgentIntent = 'discuss' | 'preview' | 'execute';
export type AgentDecision = {
  action: AgentAction;
  intent: AgentIntent;
  message: string;
  prompt: string | null;
  // 仅prepare_image存在：静态首帧和视频动作分开，不能把动作中途画面当首帧。
  imagePrompt?: string;
  // 指向本对话中发起这个目标的用户轮次，用于延续澄清与防重复执行。
  goalTurnId: string | null;
};

// JSON模式只能保障JSON格式；动作、字段组合和长度仍要由应用校验。
export function parseAgentDecision(value: unknown): AgentDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('决策必须为JSON对象');
  }
  const data = value as Record<string, unknown>;
  const keys = ['action', 'intent', 'message', 'prompt', 'goalTurnId', ...(data.action === 'prepare_image' ? ['imagePrompt'] : [])];
  if (Object.keys(data).length !== keys.length || keys.some(key => !(key in data))) {
    throw new Error('决策字段缺失或包含未知字段');
  }
  if (!['reply', 'prepare_video', 'generate_video', 'prepare_image'].includes(data.action as string) ||
      !['discuss', 'preview', 'execute'].includes(data.intent as string) ||
      typeof data.message !== 'string' || !data.message.trim() || data.message.length > 8000) {
    throw new Error('动作、意图或正文不正确');
  }
  if (data.action === 'reply') {
    if (data.prompt !== null) throw new Error('沟通动作不能携带生成参数');
  } else if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.trim().length > 4000) {
    throw new Error('生成描述为空或过长');
  }
  if ((data.intent === 'discuss' && (data.action !== 'reply' || data.goalTurnId !== null)) ||
      (data.intent !== 'discuss' && (typeof data.goalTurnId !== 'string' ||
        !data.goalTurnId.trim() || data.goalTurnId.length > 100)) ||
      (data.action === 'generate_video' && data.intent !== 'execute') ||
      (['prepare_video', 'prepare_image'].includes(data.action as string) && data.intent !== 'preview')) {
    throw new Error('动作与目标意图不一致');
  }
  if (data.action === 'prepare_image' && (typeof data.imagePrompt !== 'string' || !data.imagePrompt.trim() || data.imagePrompt.trim().length > 4000)) {
    throw new Error('静态首帧描述为空或过长');
  }
  return {
    action: data.action as AgentAction,
    intent: data.intent as AgentIntent,
    message: data.message.trim(),
    prompt: typeof data.prompt === 'string' ? data.prompt.trim() : null,
    goalTurnId: data.goalTurnId as string | null,
    ...(data.action === 'prepare_image' ? { imagePrompt: (data.imagePrompt as string).trim() } : {}),
  };
}

// 历史记录可能来自旧版本；旧/不合法数据只当作没有决策，绝不补执行。
export function readStoredDecision(value: unknown): AgentDecision | null {
  if (value == null) return null;
  // 新记录把原生工具请求和业务决策一起保存；旧五字段记录仍可读取。
  const data = value as Record<string, unknown>;
  try { return parseAgentDecision(data.version === 1 ? data.decision : value); } catch { return null; }
}
