import { parseAgentDecision, type AgentDecision } from './agent-decision.js';

// 这是方舟Chat API的工具请求，不是我们添加到content中的自定义字段。
export type AgentToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};
export type AgentChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: AgentToolCall[];
  tool_call_id?: string;
};

const goalField = { type: 'string', description: '发起这个目标的本对话用户turnId；新目标使用当前turnId。' };
const messageField = { type: 'string', description: '给用户看的简短中文说明，不宣称任务已完成。' };
const promptField = { type: 'string', description: '完整中文视频画面描述，不超过4000字符，不包含聊天话术或额外生成参数。' };

// 不使用required强制调用生成：普通聊天允许只返回content。
// prepare_video只准备方案；clarify_video只记录问题，二者都不消耗视频额度。
export type AgentToolDefinition = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};
export const AGENT_TOOLS: AgentToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'generate_video',
      description: '用户明确要求执行、关键条件足够时，提交一个5秒文生视频。仅先看方案/暂不生成时禁止使用；比例由应用固定。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { prompt: promptField, message: messageField, goalTurnId: goalField },
        required: ['prompt', 'message', 'goalTurnId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_video',
      description: '保存待确认的视频方案，不生成视频。用户要求先看方案/等确认或继续修改预览方案时使用。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { prompt: promptField, message: messageField, goalTurnId: goalField },
        required: ['prompt', 'message', 'goalTurnId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clarify_video',
      description: '视频目标缺少关键条件时记录追问，并保留用户想执行还是只预览的目标。只提问，不生成。普通闲聊不用调用。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          message: messageField, goalTurnId: goalField,
          intent: { type: 'string', enum: ['preview', 'execute'], description: '用户原目标的意图，不得把先看方案升级为执行。' },
        },
        required: ['message', 'goalTurnId', 'intent'],
      },
    },
  },
];

export type ToolResult = {
  status: 'awaiting_user_input' | 'awaiting_approval' | 'submitted' | 'submission_uncertain' | 'not_executed';
  taskId: string | null;
  taskStatus: string | null;
  error: string | null;
};
export type ToolFeedback = {
  state: 'processing' | 'completed' | 'failed';
  text: string | null;
  error: string | null;
};
// CreationTurn.agentDecision 的实际结构，不只是“决策”：
// decision 是校验后的业务含义；call/content 保留模型原生请求；两个 Feedback 保存说明。
// 不存任务状态副本，真实结果由 GenerationTask / Asset 查询后组成 ToolResult。
export type AgentToolRecord = {
  version: 1;
  decision: AgentDecision;
  call: AgentToolCall;
  content: string;
  submissionFeedback: ToolFeedback | null;
  terminalFeedback: (ToolFeedback & { taskId: string }) | null;
};

export function toolDecision(call: AgentToolCall): AgentDecision {
  if (!call.id?.trim() || call.id.length > 200 || call.type !== 'function') throw new Error('工具调用ID或类型无效');
  const args: unknown = JSON.parse(call.function.arguments);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须为对象');
  const data = args as Record<string, unknown>;
  const name = call.function.name;
  const keys = name === 'clarify_video' ? ['message', 'goalTurnId', 'intent'] : ['message', 'goalTurnId', 'prompt'];
  if (!['generate_video', 'prepare_video', 'clarify_video'].includes(name) ||
      Object.keys(data).length !== keys.length || keys.some(key => !(key in data))) {
    throw new Error('未知工具或参数');
  }
  if (name === 'clarify_video' && !['execute', 'preview'].includes(data.intent as string)) {
    throw new Error('澄清意图无效');
  }
  // 转为应用已有的状态，前端不用依赖方舟专用字段。
  return parseAgentDecision({
    action: name === 'clarify_video' ? 'reply' : name,
    intent: name === 'clarify_video' ? data.intent : name === 'generate_video' ? 'execute' : 'preview',
    message: data.message,
    prompt: name === 'clarify_video' ? null : data.prompt,
    goalTurnId: data.goalTurnId,
  });
}

export function readToolRecord(value: unknown): AgentToolRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as AgentToolRecord;
  try {
    if (record.version !== 1) return null;
    parseAgentDecision(record.decision);
    toolDecision(record.call);
    // 兼容旧 JSON 中多余的 result，但不将它作为任务事实。
    // 保留原对象用于后续数据库 equals 条件更新；读取时不能先删键，否则旧记录抢占失败。
    return record;
  } catch { return null; }
}
