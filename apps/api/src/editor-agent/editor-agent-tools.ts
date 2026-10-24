import type {
  AgentToolCall,
  AgentToolDefinition,
} from '../conversations/agent-tools.js';

export type TrimRange = { start: number; end: number };
export type EditorSnapshot = {
  taskId?: string;
  projectId?: string;
  assetId: string;
  duration: number;
  revision: number;
  range: TrimRange;
};
export type TrimReceipt = {
  status: 'applied' | 'unchanged';
  range: TrimRange;
  revision: number;
};

// 复用同一个模型/协议，但根据编辑器当前能力缩小可用工具集，不另建生成Agent。
export const EDITOR_TOOLS: AgentToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'trim_video',
      description:
        '为当前视频提出一个保留区间，单位为原素材秒数。只提出建议，不代表已经修改；用户确认后由浏览器执行。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          start: {
            type: 'number',
            description: '原素材中的保留起点，包含该时刻。',
          },
          end: {
            type: 'number',
            description: '原素材中的保留终点，晚于起点且不超过真实素材时长。',
          },
          message: {
            type: 'string',
            description: '简短中文解释，不能宣称已经裁剪、导出或生成视频。',
          },
        },
        required: ['start', 'end', 'message'],
      },
    },
  },
];

// HTTP输入、模型输出都要运行时检查，不能只相信TypeScript类型或JSON Schema。
export function objectWithKeys(
  value: unknown,
  keys: string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('需要对象');
  const data = value as Record<string, unknown>;
  if (
    Object.keys(data).length !== keys.length ||
    keys.some((key) => !(key in data))
  )
    throw new Error('字段不正确');
  return data;
}
export function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error('文本无效或过长');
  return value.trim();
}
export function parseRange(value: unknown, duration: number): TrimRange {
  const { start, end } = objectWithKeys(value, ['start', 'end']);
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end > duration ||
    start >= end ||
    end - start + Number.EPSILON * Math.max(1, duration) * 4 <
      Math.min(0.1, duration)
  ) {
    throw new Error('裁剪区间无效、越界或不足最小时长');
  }
  return { start, end };
}
export function parseSnapshot(value: unknown): EditorSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('快照无效');
  const raw = value as Record<string, unknown>;
  const data = objectWithKeys(value, [
    ...('taskId' in raw ? ['taskId'] : []),
    ...('projectId' in raw ? ['projectId'] : []),
    'assetId',
    'duration',
    'revision',
    'range',
  ]);
  if (
    typeof data.duration !== 'number' ||
    !Number.isFinite(data.duration) ||
    data.duration <= 0 ||
    data.duration > 3600 ||
    typeof data.revision !== 'number' ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    data.revision >= Number.MAX_SAFE_INTEGER
  )
    throw new Error('媒体快照无效');
  return {
    ...('taskId' in data ? { taskId: boundedText(data.taskId, 200) } : {}),
    ...('projectId' in data
      ? { projectId: boundedText(data.projectId, 200) }
      : {}),
    assetId: boundedText(data.assetId, 200),
    duration: data.duration,
    revision: data.revision,
    range: parseRange(data.range, data.duration),
  };
}
export function parseTrimCall(
  value: unknown,
  duration: number,
): { call: AgentToolCall; range: TrimRange; message: string } {
  const data = objectWithKeys(value, ['id', 'type', 'function']);
  const fn = objectWithKeys(data.function, ['name', 'arguments']);
  if (data.type !== 'function' || fn.name !== 'trim_video')
    throw new Error('编辑器不支持此工具');
  const argsText = boundedText(fn.arguments, 2000);
  const args = objectWithKeys(JSON.parse(argsText), [
    'start',
    'end',
    'message',
  ]);
  return {
    call: {
      id: boundedText(data.id, 200),
      type: 'function',
      function: { name: 'trim_video', arguments: argsText },
    },
    range: parseRange({ start: args.start, end: args.end }, duration),
    message: boundedText(args.message, 800),
  };
}
