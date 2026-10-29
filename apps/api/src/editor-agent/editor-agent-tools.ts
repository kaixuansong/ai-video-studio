import type {
  AgentToolCall,
  AgentToolDefinition,
} from '../conversations/agent-tools.js';
import type { ProjectSnapshot } from '../projects/project-snapshot.js';

export type TrimRange = { start: number; end: number };
export type EditorSnapshot = {
  taskId?: string;
  projectId?: string;
  assetId: string;
  duration: number;
  revision: number;
  range: TrimRange;
  // duration/range属于当前素材；timeline属于整条成片，两种时间不能混用。
  timeline: { duration: number; subtitleCount: number };
  selection: 'video' | 'subtitle' | 'audio';
};
export type SubtitleInput = { text: string; start: number; end: number };
export type SubtitleReceipt = {
  status: 'applied';
  subtitle: NonNullable<ProjectSnapshot['subtitles']>[number];
  revision: number;
};
export type TrimReceipt = {
  status: 'applied' | 'unchanged';
  range: TrimRange;
  revision: number;
};
export type ProjectTrimReceipt = TrimReceipt & {
  duration: number;
  videoClipCount: number;
  subtitleCount: number;
  audioClipCount: number;
};
export type ProjectSubtitleReceipt = ProjectTrimReceipt & SubtitleReceipt;

// 复用同一个模型/协议，但根据编辑器当前能力缩小可用工具集，不另建生成Agent。
export const EDITOR_TOOLS: AgentToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'trim_video',
      description:
        '为当前选中视频片段提出一个保留区间，单位为原素材秒数，不用于整条成片截取。只提出建议，不代表已经修改；用户确认后由浏览器执行。',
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
  {
    type: 'function',
    function: {
      name: 'trim_project',
      description:
        '保留整条成片的指定区间，单位为成片秒数，可跨多个视频片段。确认后程序统一裁剪视频、字幕和音乐并前移，一次撤销恢复。不用于原素材裁剪。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          start: { type: 'number', description: '成片保留起点，至少0秒。' },
          end: { type: 'number', description: '成片保留终点，不超过timeline.duration；不能用当前素材duration作上限。' },
          message: { type: 'string', description: '中文说明保留的是成片范围，三轨会一起截取和前移，等待确认。' },
        },
        required: ['start', 'end', 'message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_subtitle',
      description:
        '在成片时间上新增一条可编辑字幕。只提出建议，用户确认后才添加；不识别语音、不分析画面、不修改或删除已有字幕。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: {
            type: 'string',
            description: '字幕文案，1～200字，不是工具说明。',
          },
          start: {
            type: 'number',
            description: '成片上的开始秒数，不能使用原素材时间。',
          },
          end: {
            type: 'number',
            description:
              '成片上的结束秒数，晚于开始且不超过timeline.duration。',
          },
          message: {
            type: 'string',
            description: '简短中文说明，提示等待确认，不能宣称已添加。',
          },
        },
        required: ['text', 'start', 'end', 'message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'trim_project_with_subtitle',
      description: '固定组合：先截取成片范围并将三轨前移，再在裁剪后的成片添加一条字幕。两步一起等待用户确认，一次提交/撤销；不是两个独立工具，不生成视频。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          start: { type: 'number', description: '修改前成片的保留起点。' },
          end: { type: 'number', description: '修改前成片的保留终点，不超过timeline.duration。' },
          subtitle: { type: 'object', additionalProperties: false,
            properties: {
              text: { type: 'string', description: '用户给出的或明确允许创作的字幕文案，1～200字。' },
              start: { type: 'number', description: '裁剪后新成片的字幕开始时间，至少0秒，不是修改前的成片时间。' },
              end: { type: 'number', description: '裁剪后新成片的字幕结束时间，晚于开始且不超过end-start；实际内容更短时由浏览器拒绝整组。' },
            }, required: ['text', 'start', 'end'] },
          message: { type: 'string', description: '说明先裁剪再加字幕的顺序和两种时间基准，等待一次确认，不宣称已执行。' },
        }, required: ['start', 'end', 'subtitle', 'message'],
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
export function parseRange(value: unknown, duration: number, minimum = Math.min(0.1, duration)): TrimRange {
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
      minimum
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
    'timeline',
    'selection',
  ]);
  const timeline = objectWithKeys(data.timeline, ['duration', 'subtitleCount']);
  if (
    typeof data.duration !== 'number' ||
    !Number.isFinite(data.duration) ||
    data.duration <= 0 ||
    data.duration > 3600 ||
    typeof data.revision !== 'number' ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    data.revision >= Number.MAX_SAFE_INTEGER ||
    typeof timeline.duration !== 'number' ||
    !Number.isFinite(timeline.duration) ||
    timeline.duration <= 0 ||
    timeline.duration > 720000 ||
    typeof timeline.subtitleCount !== 'number' ||
    !Number.isInteger(timeline.subtitleCount) ||
    timeline.subtitleCount < 0 ||
    timeline.subtitleCount > 100 ||
    !['video', 'subtitle', 'audio'].includes(data.selection as string)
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
    // 成片截取可能在切点留下不足0.1秒的合法片段，不能把交互最小时长当文件有效性。
    range: parseRange(data.range, data.duration, 0),
    timeline: {
      duration: timeline.duration,
      subtitleCount: timeline.subtitleCount,
    },
    selection: data.selection as EditorSnapshot['selection'],
  };
}
// 只在模型输出/结果HTTP入口解析一次；内部按工具种类分派，不靠正文猜动作。
export function parseEditorCall(value: unknown, snapshot: EditorSnapshot) {
  const data = objectWithKeys(value, ['id', 'type', 'function']);
  const fn = objectWithKeys(data.function, ['name', 'arguments']);
  if (
    data.type !== 'function' ||
    !['trim_video', 'trim_project', 'add_subtitle', 'trim_project_with_subtitle'].includes(fn.name as string)
  )
    throw new Error('编辑器不支持此工具');
  const trimming = fn.name === 'trim_video';
  const subtitle = fn.name === 'add_subtitle';
  const combined = fn.name === 'trim_project_with_subtitle';
  if (trimming && snapshot.selection !== 'video')
    throw new Error('请先选择视频片段');
  if (subtitle && snapshot.timeline.subtitleCount >= 100)
    throw new Error('字幕最多100条');
  const argsText = boundedText(fn.arguments, 2000);
  const args = objectWithKeys(
    JSON.parse(argsText),
    subtitle ? ['text', 'start', 'end', 'message'] : combined ? ['start', 'end', 'subtitle', 'message'] : ['start', 'end', 'message'],
  );
  const range = parseRange(
    { start: args.start, end: args.end },
    trimming ? snapshot.duration : snapshot.timeline.duration,
  );
  const common = {
    call: {
      id: boundedText(data.id, 200),
      type: 'function',
      function: { name: fn.name, arguments: argsText },
    } as AgentToolCall,
    message: boundedText(args.message, 800),
  };
  if (trimming) return { ...common, kind: 'trim_video' as const, range };
  if (combined) {
    const input = objectWithKeys(args.subtitle, ['text', 'start', 'end']);
    return { ...common, kind: 'trim_project_with_subtitle' as const, range,
      subtitle: { text: boundedText(input.text, 200), ...parseRange({ start: input.start, end: input.end }, range.end - range.start) } };
  }
  if (!subtitle) return { ...common, kind: 'trim_project' as const, range };
  return {
    ...common,
    kind: 'add_subtitle' as const,
    subtitle: { text: boundedText(args.text, 200), ...range },
  };
}

// 两种字幕工具回执共用同一校验：ID由程序生成，文案/时间必须对应提议，样式仍是固定默认值。
export function parseCreatedSubtitle(value: unknown, expected: SubtitleInput) {
  const subtitle = objectWithKeys(value, ['id', 'text', 'start', 'end', 'fontSize', 'color']);
  if (subtitle.text !== expected.text || subtitle.start !== expected.start || subtitle.end !== expected.end ||
    subtitle.fontSize !== 36 || subtitle.color !== '#ffffff') throw new Error('字幕回执与建议不一致');
  return { id: boundedText(subtitle.id, 200), ...expected, fontSize: 36, color: '#ffffff' };
}
