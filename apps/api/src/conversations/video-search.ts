import { BadRequestException } from '@nestjs/common';
import type { AgentChatMessage, AgentToolCall, AgentToolDefinition } from './agent-tools.js';

export const VIDEO_SEARCH_TOOL: AgentToolDefinition = {
  type: 'function', function: {
    name: 'find_video',
    description: '按内容线索寻找本对话已有成功视频。只检索名称和已保存的成功观察，不读取媒体、不生成。已有明确taskId时不必搜索；每轮最多一次。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      keywords: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 30 },
        description: '提取1～5个简短检索词，如[小狗,追球]；不要整段用户原话。采用字面匹配，不支持同义词和否定条件。' },
    }, required: ['keywords'] },
  },
};
export const VIDEO_SEARCH_RULES = '用户按内容寻找本对话以前的视频而来源不明确时，可以先find_video，再依据真实候选回答或选择understand_video。候选含taskId、assetId、匹配词及依据；名称匹配不是画面事实，观察只是AI证据且可能有误，部分词命中不表示满足全部要求。无匹配不代表整个资产库没有该视频，无观察不代表画面没有该物体；不得声称搜索时重新看过视频。不默认取第一条作为用户已采用的来源，多条仍有歧义就澄清。检索不修改首帧、引用或执行权限，不在对话页拼接／剪辑。';

type Evidence = { kind: 'name' | 'describe' | 'transcribe' | 'result_review'; text: string; observationTurnId?: string; observedAt?: string };
export type SearchableVideo = {
  taskId: string; sourceTurnId: string; assetId: string; name: string;
  observations: { turnId: string; mode: 'describe' | 'transcribe'; content: string; question?: string; observedAt?: string; source?: 'result_review' }[];
};
// 用户明确引用的视频：身份和少量完整观察固定进入当前上下文，不依赖近期历史窗口。
export type SourceVideoContext = {
  taskId: string;
  source: { sourceTurnId: string; assetId: string; name: string } | null;
  observations: SearchableVideo['observations'];
};
export function readSourceVideoContext(record: unknown): SourceVideoContext | null {
  return record && typeof record === 'object' && 'sourceVideoContext' in record ? record.sourceVideoContext as SourceVideoContext : null;
}
export type VideoSearch = {
  call: AgentToolCall; keywords: string[]; totalVideos: number; observedVideos: number;
  matches: { taskId: string; sourceTurnId: string; assetId: string; name: string;
    matchedKeywords: string[]; missingKeywords: string[]; evidence: Evidence[] }[];
};

// 模型参数只在工具入口校验；内部排序直接使用这里归一化后的检索词。
export function parseSearchKeywords(call: AgentToolCall): string[] {
  let value: unknown;
  try { value = JSON.parse(call.function.arguments); }
  catch { throw new BadRequestException('视频检索参数不是有效JSON'); }
  const args = value as { keywords?: unknown } | null;
  if (call.type !== 'function' || !call.id.trim() || call.id.length > 200 || call.function.name !== 'find_video' ||
    !args || Object.keys(args).join(',') !== 'keywords' || !Array.isArray(args.keywords) ||
    !args.keywords.length || args.keywords.length > 5 || args.keywords.some(word => typeof word !== 'string' || !word.trim() || word.length > 30)) {
    throw new BadRequestException('视频检索需要1～5个有效关键词');
  }
  return [...new Set((args.keywords as string[]).map(word => word.trim().toLowerCase()))];
}

export function rankVideoSources(videos: SearchableVideo[], keywords: string[]): VideoSearch['matches'] {
  return videos.map(video => {
    const sources: Evidence[] = [{ kind: 'name', text: video.name }, ...video.observations.map(item => ({
      kind: item.source ?? item.mode, text: item.content, observationTurnId: item.turnId,
      ...(item.observedAt ? { observedAt: item.observedAt } : {}),
    }))];
    const texts = sources.map(source => source.text.toLowerCase());
    const matchedKeywords = keywords.filter(word => texts.some(text => text.includes(word)));
    // 只摘录命中附近文字，不把原生成prompt或模型猜测包装成已观察内容。
    const evidence = sources.flatMap((source, index) => {
      const word = matchedKeywords.find(word => texts[index]!.includes(word));
      if (!word) return [];
      const at = texts[index]!.indexOf(word);
      return [{ ...source, text: source.text.slice(Math.max(0, at - 50), at + 250) }];
    }).slice(0, 2);
    const { observations: _observations, ...identity } = video;
    return { ...identity, matchedKeywords, missingKeywords: keywords.filter(word => !matchedKeywords.includes(word)), evidence };
  }).filter(item => item.matchedKeywords.length)
    .sort((a, b) => b.matchedKeywords.length - a.matchedKeywords.length).slice(0, 5);
}

export function readVideoSearch(record: unknown): VideoSearch | null {
  return record && typeof record === 'object' && 'videoSearch' in record ? record.videoSearch as VideoSearch : null;
}
export function videoSearchMessages(search: VideoSearch): AgentChatMessage[] {
  const { call, ...result } = search;
  return [{ role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) }];
}
