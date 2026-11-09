import type { AgentToolCall } from './agent-tools.js';
import type { TaskBrief } from './task-brief.js';
import type { VideoSearch, SourceVideoContext } from './video-search.js';

// 首版固定范围，由程序写入，不接受模型或客户端扩大额度。
export const RUN_POLICY = { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 5 } as const;
export class RunBudgetError extends Error {}
// 一条回复消息，不是新的自主运行。目标/状态写在已有JSON里，不继承新生成权限。
export type ImageReplyRecord = {
  kind: 'image_reply'; state: 'pending' | 'processing' | 'completed' | 'failed';
  targetTurnId: string | null; assetId?: string; call?: AgentToolCall;
};
export function readImageReply(value: unknown): ImageReplyRecord | null {
  return value && typeof value === 'object' && 'kind' in value && value.kind === 'image_reply' ? value as ImageReplyRecord : null;
}
export type RunStep = {
  call: AgentToolCall;
  action: 'prepare_image' | 'generate_video';
  text: string;
  status: 'running' | 'succeeded' | 'failed' | 'unconfirmed';
  assetId?: string;
  // 接受的是这次实际生成的图片，不是再次授权生图。
  approvedAt?: string;
  taskId?: string;
  error?: string;
};

// 内部保留原生调用以构建下一次模型上下文；页面只收工具事实，不展示原始JSON。
export function presentRun<T extends { steps: unknown }>(run: T, taskBrief: TaskBrief | null = null, videoSearch: VideoSearch | null = null,
  sourceVideoContext: SourceVideoContext | null = null) {
  // 页面看来源与匹配依据，不把原生工具call作为可执行入口。
  const search = videoSearch ? { keywords: videoSearch.keywords, totalVideos: videoSearch.totalVideos,
    observedVideos: videoSearch.observedVideos, matches: videoSearch.matches } : null;
  return { ...run, taskBrief, videoSearch: search, sourceVideoContext, steps: (run.steps as RunStep[]).map(({ call, ...step }) => ({ ...step, id: call.id })) };
}
