import { BadRequestException } from '@nestjs/common';

export type ProjectSnapshot = {
  // assetId保留为旧协议兼容字段；素材引用改为集合。
  assetId: string | null;
  assets?: { id: string; name: string; duration: number | null }[];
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
      ...(assets ? { assets } : {}),
      clips,
      selectedClipId: s.selectedClipId,
    } as ProjectSnapshot,
  };
}
