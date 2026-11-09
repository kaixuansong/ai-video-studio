import { BadRequestException } from '@nestjs/common';

type ProjectAudio = { assetId: string; name: string; duration: number; volume: number;
  start?: number; sourceStart?: number; sourceEnd?: number };
export type AudioClip = ProjectAudio & { id: string; start: number; sourceStart: number; sourceEnd: number };
export type ProjectSnapshot = {
  // assetId保留为旧协议兼容字段；素材引用改为集合。
  assetId: string | null;
  assets?: { id: string; name: string; duration: number | null }[];
  clips: {
    id: string;
    assetId: string;
    sourceStart: number;
    sourceEnd: number;
    volume?: number;
  }[];
  selectedClipId: string | null;
  subtitles?: {
    id: string; text: string; start: number; end: number; fontSize: number; color: string;
    position?: { x: number; y: number };
  }[];
  // 一条音乐独立定位、裁剪；缺少范围的旧JSON仍表示从0秒播放完整素材。
  backgroundAudio?: ProjectAudio | null;
  audioClips?: AudioClip[];
};

export function parseProjectInput(value: unknown) {
  const fail = (): never => {
    throw new BadRequestException('项目名称或编辑快照无效');
  };
  if (!value || typeof value !== 'object') return fail();
  const data = value as Record<string, unknown>;
  if (
    typeof data.name !== 'string' ||
    !data.name.trim() ||
    data.name.length > 80
  )
    return fail();
  if (!data.snapshot || typeof data.snapshot !== 'object') return fail();
  const s = data.snapshot as Record<string, unknown>;
  if (
    s.assetId !== null &&
    (typeof s.assetId !== 'string' || !s.assetId || s.assetId.length > 200)
  )
    return fail();
  if (!Array.isArray(s.clips) || s.clips.length > 200) return fail();
  let assets: NonNullable<ProjectSnapshot['assets']> | undefined;
  if ('assets' in s) {
    if (!Array.isArray(s.assets) || s.assets.length > 10) return fail();
    assets = s.assets.map((value: unknown) => {
      if (!value || typeof value !== 'object') return fail();
      const a = value as Record<string, unknown>;
      if (typeof a.id !== 'string' || !a.id || a.id.length > 200 ||
        typeof a.name !== 'string' || !a.name.trim() || a.name.length > 80 ||
        (a.duration !== null && (typeof a.duration !== 'number' || !Number.isFinite(a.duration) || a.duration <= 0 || a.duration > 3600))) return fail();
      return { id: a.id, name: a.name.trim(), duration: a.duration as number | null };
    });
    if (new Set(assets.map(a => a.id)).size !== assets.length || s.assetId !== (assets[0]?.id ?? null)) return fail();
  }
  const assetIds = assets?.map(a => a.id) ?? (s.assetId ? [s.assetId] : []);
  const ids = new Set<string>();
  const clips = s.clips.map((value: unknown) => {
    if (!value || typeof value !== 'object') return fail();
    const c = value as Record<string, unknown>;
    const sourceDuration = assets?.find(a => a.id === c.assetId)?.duration;
    if (
      typeof c.id !== 'string' ||
      !c.id ||
      c.id.length > 200 ||
      ids.has(c.id) ||
      typeof c.assetId !== 'string' ||
      !assetIds.includes(c.assetId) ||
      typeof c.sourceStart !== 'number' ||
      !Number.isFinite(c.sourceStart) ||
      c.sourceStart < 0 ||
      typeof c.sourceEnd !== 'number' ||
      !Number.isFinite(c.sourceEnd) ||
      (c.volume !== undefined && (typeof c.volume !== 'number' || !Number.isFinite(c.volume) || c.volume < 0 || c.volume > 1)) ||
      c.sourceEnd > 3600 ||
      c.sourceEnd <= c.sourceStart ||
      (sourceDuration != null && c.sourceEnd > sourceDuration)
    )
      return fail();
    ids.add(c.id);
    return {
      id: c.id,
      assetId: c.assetId,
      sourceStart: c.sourceStart,
      sourceEnd: c.sourceEnd,
      // 缺省保持旧JSON原样；有值时完整保存，0表示静音。
      ...(c.volume !== undefined ? { volume: c.volume as number } : {}),
    };
  });
  if (
    (s.selectedClipId !== null &&
      (typeof s.selectedClipId !== 'string' || !ids.has(s.selectedClipId))) ||
    (s.assetId === null && clips.length > 0)
  )
    return fail();
  // HTTP入口只校验一次。保存的仍是工程JSON，不烧录字幕、不处理媒体文件。
  let subtitles: ProjectSnapshot['subtitles'];
  if ('subtitles' in s) {
    if (!Array.isArray(s.subtitles) || s.subtitles.length > 100) return fail();
    const subtitleIds = new Set<string>();
    subtitles = s.subtitles.map((value: unknown) => {
      if (!value || typeof value !== 'object') return fail();
      const t = value as Record<string, unknown>;
      if (typeof t.id !== 'string' || !t.id || t.id.length > 200 || subtitleIds.has(t.id) ||
        typeof t.text !== 'string' || !t.text.trim() || t.text.trim().length > 200 ||
        typeof t.start !== 'number' || !Number.isFinite(t.start) || t.start < 0 ||
        typeof t.end !== 'number' || !Number.isFinite(t.end) || t.end <= t.start || t.end > 200 * 3600 ||
        typeof t.fontSize !== 'number' || !Number.isInteger(t.fontSize) || t.fontSize < 12 || t.fontSize > 72 ||
        typeof t.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(t.color)) return fail();
      subtitleIds.add(t.id);
      let position: { x: number; y: number } | undefined;
      if (t.position !== undefined) {
        if (!t.position || typeof t.position !== 'object') return fail();
        const p = t.position as Record<string, unknown>;
        if (typeof p.x !== 'number' || !Number.isFinite(p.x) || p.x < 0 || p.x > 1 ||
            typeof p.y !== 'number' || !Number.isFinite(p.y) || p.y < 0 || p.y > 1) return fail();
        position = { x: p.x, y: p.y };
      }
      return { id: t.id, text: t.text.trim(), start: t.start, end: t.end, fontSize: t.fontSize, color: t.color,
        ...(position ? { position } : {}) };
    });
  }
  // 新数组与旧单对象共用媒体参数校验；新协议额外要求片段ID和明确范围。
  function parseAudio(value: unknown): ProjectAudio {
    if (!value || typeof value !== 'object') return fail();
    const a = value as Record<string, unknown>;
    if (typeof a.assetId !== 'string' || !a.assetId || a.assetId.length > 200 ||
      typeof a.name !== 'string' || !a.name.trim() || a.name.length > 80 ||
      typeof a.duration !== 'number' || !Number.isFinite(a.duration) || a.duration <= 0 || a.duration > 3600 ||
      typeof a.volume !== 'number' || !Number.isFinite(a.volume) || a.volume < 0 || a.volume > 1) return fail();
    const audio: ProjectAudio = { assetId: a.assetId, name: a.name.trim(), duration: a.duration, volume: a.volume };
    const start = 'start' in a ? a.start : 0;
    const sourceStart = 'sourceStart' in a ? a.sourceStart : 0;
    const sourceEnd = 'sourceEnd' in a ? a.sourceEnd : a.duration;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > 720000 ||
      typeof sourceStart !== 'number' || !Number.isFinite(sourceStart) || sourceStart < 0 ||
      typeof sourceEnd !== 'number' || !Number.isFinite(sourceEnd) || sourceEnd <= sourceStart || sourceEnd > a.duration) return fail();
    if ('start' in a) audio.start = start;
    if ('sourceStart' in a) audio.sourceStart = sourceStart;
    if ('sourceEnd' in a) audio.sourceEnd = sourceEnd;
    return audio;
  }
  let audioClips: AudioClip[] | undefined;
  let backgroundAudio: ProjectSnapshot['backgroundAudio'];
  if ('audioClips' in s) {
    if (!Array.isArray(s.audioClips) || s.audioClips.length > 100) return fail();
    audioClips = s.audioClips.map((value: unknown) => {
      const audio = parseAudio(value);
      const a = value as Record<string, unknown>;
      if (typeof a.id !== 'string' || !a.id || a.id.length > 200 ||
        audio.start === undefined || audio.sourceStart === undefined || audio.sourceEnd === undefined) return fail();
      return { ...audio, id: a.id, start: audio.start, sourceStart: audio.sourceStart, sourceEnd: audio.sourceEnd };
    });
    const sorted = [...audioClips].sort((a, b) => a.start - b.start);
    if (new Set(sorted.map(a => a.id)).size !== sorted.length || sorted.some((a, index) =>
      a.assetId !== sorted[0]!.assetId || a.duration !== sorted[0]!.duration ||
      (index > 0 && a.start < sorted[index - 1]!.start + sorted[index - 1]!.sourceEnd - sorted[index - 1]!.sourceStart))) return fail();
  } else if ('backgroundAudio' in s) {
    backgroundAudio = s.backgroundAudio === null ? null : parseAudio(s.backgroundAudio);
  }
  return {
    name: data.name.trim(),
    snapshot: {
      assetId: s.assetId,
      ...(assets ? { assets } : {}),
      clips,
      selectedClipId: s.selectedClipId,
      ...(subtitles ? { subtitles } : {}),
      ...(backgroundAudio !== undefined ? { backgroundAudio } : {}),
      ...(audioClips !== undefined ? { audioClips } : {}),
    } as ProjectSnapshot,
  };
}
