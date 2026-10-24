import { BadRequestException } from '@nestjs/common';

export type ProjectSnapshot = {
  // 首版播放器一次处理一个素材；片段仍各自引用资产，未来不以任务作为项目身份。
  assetId: string | null;
  clips: {
    id: string;
    assetId: string;
    sourceStart: number;
    sourceEnd: number;
  }[];
  selectedClipId: string | null;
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
  const ids = new Set<string>();
  const clips = s.clips.map((value: unknown) => {
    if (!value || typeof value !== 'object') return fail();
    const c = value as Record<string, unknown>;
    if (
      typeof c.id !== 'string' ||
      !c.id ||
      c.id.length > 200 ||
      ids.has(c.id) ||
      typeof c.assetId !== 'string' ||
      c.assetId !== s.assetId ||
      typeof c.sourceStart !== 'number' ||
      !Number.isFinite(c.sourceStart) ||
      c.sourceStart < 0 ||
      typeof c.sourceEnd !== 'number' ||
      !Number.isFinite(c.sourceEnd) ||
      c.sourceEnd > 3600 ||
      c.sourceEnd <= c.sourceStart
    )
      return fail();
    ids.add(c.id);
    return {
      id: c.id,
      assetId: c.assetId,
      sourceStart: c.sourceStart,
      sourceEnd: c.sourceEnd,
    };
  });
  if (
    (s.selectedClipId !== null &&
      (typeof s.selectedClipId !== 'string' || !ids.has(s.selectedClipId))) ||
    (s.assetId === null && clips.length > 0)
  )
    return fail();
  return {
    name: data.name.trim(),
    snapshot: {
      assetId: s.assetId,
      clips,
      selectedClipId: s.selectedClipId,
    } as ProjectSnapshot,
  };
}
