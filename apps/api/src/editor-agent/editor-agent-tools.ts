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
  timeline: { duration: number; subtitleCount: number; clipStart?: number };
  selection: 'video' | 'subtitle' | 'audio';
};
// 空项目不伪造素材ID、时长或选区；它只提供创作所需的项目身份。
export type ProjectCreationSnapshot = { kind: 'project'; projectId: string; revision: number };
export type EditorContext = EditorSnapshot | ProjectCreationSnapshot;
export type SubtitleInput = { text: string; start: number; end: number };
export type SubtitleReceipt = {
  status: 'applied';
  subtitle: NonNullable<ProjectSnapshot['subtitles']>[number];
  revision: number;
};
export type CaptionsReceipt = { status: 'applied'; subtitles: SubtitleReceipt['subtitle'][]; revision: number };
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

// 这是只读中间步骤，不是交给浏览器执行的编辑命令。素材和范围由快照固定，模型不能换目标。
export const EDITOR_VIDEO_UNDERSTANDING_TOOL: AgentToolDefinition = {
  type: 'function', function: {
    name: 'understand_video',
    description: '需要按实际画面裁剪当前片段，或根据画面创作1～3句字幕时，先读取视频与事件时间。已有具体时间的裁剪、用户指定文案的普通字幕无需读取。仅当前视频选中时可用，一次请求最多读取一次；不处理整条成片、多素材或逐字语音字幕。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      question: { type: 'string', description: '1～500字，说明用户要裁剪还是画面配文，以及需要观察的事件、原素材起止时间与依据。不编造时间；未找到或不确定时明确说明。' },
    }, required: ['question'] },
  },
};

// 复用同一个模型/协议，但根据编辑器当前能力缩小可用工具集，不另建生成Agent。
export const EDITOR_TOOLS: AgentToolDefinition[] = [
  {
    type: 'function', function: {
      name: 'add_video_captions',
      description: '读取真实视频之后，根据当前片段画面创作1～3句字幕草稿；不是语音转写。不修改视频或已有字幕，用户可修改草稿，确认后一次加入字幕轨、一次撤销。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        subtitles: { type: 'array', minItems: 1, maxItems: 3, items: {
          type: 'object', additionalProperties: false, properties: {
            text: { type: 'string', description: '1～200字的画面配文，不冒充人物原话。' },
            start: { type: 'number', description: '原素材绝对秒数，位于当前range内；程序转换为成片时间。' },
            end: { type: 'number', description: '原素材绝对秒数，晚于start至少0.1秒；各句按时间排列且不重叠。' },
          }, required: ['text', 'start', 'end'],
        } },
        message: { type: 'string', description: '简短说明是画面配文草稿，等待用户修改、预览和确认。' },
      }, required: ['subtitles', 'message'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_video',
      description: '为当前已保存项目准备一个新视频片段（时长与分辨率由用户在确认时选择），可使用程序固定的单张首帧。只准备建议，点击确认才生成，成功后用户另行追加到视频轨末尾。不裁剪、不覆盖现有工程，不分析或续接原视频画面。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: '完整的新片段画面和动作要求，最多4000字，不含对工程的操作命令。' },
          ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'], description: '用户指定比例；未指定时沿用videoReference.ratio，没有引用则默认16:9。' },
          message: { type: 'string', description: '简短说明生成新片段、等待确认，不宣称已生成或追加。' },
        }, required: ['prompt', 'ratio', 'message'],
      },
    },
  },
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
  const timeline = objectWithKeys(data.timeline, ['duration', 'subtitleCount',
    ...(data.timeline && typeof data.timeline === 'object' && 'clipStart' in data.timeline ? ['clipStart'] : [])]);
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
  // 成片截取可能留下不足0.1秒的合法片段，不能把交互最小时长当文件有效性。
  const range = parseRange(data.range, data.duration, 0);
  if ('clipStart' in timeline && (typeof timeline.clipStart !== 'number' || !Number.isFinite(timeline.clipStart) ||
    timeline.clipStart < 0 || timeline.clipStart + (range.end - range.start) > timeline.duration))
    throw new Error('片段成片位置无效');
  return {
    ...('taskId' in data ? { taskId: boundedText(data.taskId, 200) } : {}),
    ...('projectId' in data
      ? { projectId: boundedText(data.projectId, 200) }
      : {}),
    assetId: boundedText(data.assetId, 200),
    duration: data.duration,
    revision: data.revision,
    range,
    timeline: {
      duration: timeline.duration,
      subtitleCount: timeline.subtitleCount,
      ...('clipStart' in timeline ? { clipStart: timeline.clipStart as number } : {}),
    },
    selection: data.selection as EditorSnapshot['selection'],
  };
}
// 只在模型输出/结果HTTP入口解析一次；内部按工具种类分派，不靠正文猜动作。
export function parseEditorContext(value: unknown): EditorContext {
  if (value && typeof value === 'object' && 'kind' in value) {
    const data = objectWithKeys(value, ['kind', 'projectId', 'revision']);
    if (data.kind !== 'project' || !Number.isSafeInteger(data.revision) ||
      (data.revision as number) < 0 || (data.revision as number) >= Number.MAX_SAFE_INTEGER)
      throw new Error('项目上下文无效');
    return { kind: 'project', projectId: boundedText(data.projectId, 200), revision: data.revision as number };
  }
  return parseSnapshot(value);
}

export function parseEditorCall(value: unknown, snapshot: EditorContext) {
  const data = objectWithKeys(value, ['id', 'type', 'function']);
  const fn = objectWithKeys(data.function, ['name', 'arguments']);
  if (
    data.type !== 'function' ||
    !['generate_video', 'trim_video', 'trim_project', 'add_subtitle', 'add_video_captions', 'trim_project_with_subtitle'].includes(fn.name as string)
  )
    throw new Error('编辑器不支持此工具');
  if (fn.name === 'generate_video') {
    if (!snapshot.projectId) throw new Error('请先保存项目');
    const argsText = boundedText(fn.arguments, 6000);
    const args = objectWithKeys(JSON.parse(argsText), ['prompt', 'ratio', 'message']);
    if (!['16:9', '9:16', '1:1'].includes(args.ratio as string)) throw new Error('视频比例无效');
    return {
      kind: 'generate_video' as const, prompt: boundedText(args.prompt, 4000),
      ratio: args.ratio as '16:9' | '9:16' | '1:1', message: boundedText(args.message, 800),
      call: { id: boundedText(data.id, 200), type: 'function' as const,
        function: { name: 'generate_video', arguments: argsText } },
    };
  }
  if ('kind' in snapshot) throw new Error('没有素材上下文，只能准备生成新视频');
  if (fn.name === 'add_video_captions') {
    const argsText = boundedText(fn.arguments, 4000);
    const args = objectWithKeys(JSON.parse(argsText), ['subtitles', 'message']);
    if (snapshot.selection !== 'video' || snapshot.timeline.clipStart === undefined ||
      !Array.isArray(args.subtitles) || args.subtitles.length < 1 || args.subtitles.length > 3 ||
      snapshot.timeline.subtitleCount + args.subtitles.length > 100) throw new Error('字幕草稿数量或目标无效');
    let previousEnd = snapshot.range.start;
    const subtitles = args.subtitles.map(value => {
      const input = objectWithKeys(value, ['text', 'start', 'end']);
      const range = parseRange({ start: input.start, end: input.end }, snapshot.range.end);
      if (range.start < previousEnd) throw new Error('字幕超出所选范围或互相重叠');
      previousEnd = range.end;
      // 模型定位原素材；时间线位置由程序换算，不让模型自行估算前面片段的长度。
      return { text: boundedText(input.text, 200),
        start: snapshot.timeline.clipStart! + (range.start - snapshot.range.start),
        end: snapshot.timeline.clipStart! + (range.end - snapshot.range.start) };
    });
    return { kind: 'add_video_captions' as const, subtitles, message: boundedText(args.message, 800),
      call: { id: boundedText(data.id, 200), type: 'function' as const,
        function: { name: 'add_video_captions', arguments: argsText } } };
  }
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
