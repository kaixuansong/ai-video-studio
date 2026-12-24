import { authenticatedFetch } from './auth'
import { z } from 'zod'

const id = z.string().min(1).max(200)
const projectAssetSchema = z.object({
  id, name: z.string().min(1).max(80), duration: z.number().finite().positive().max(3600).nullable(),
}).strict()
export type ProjectAsset = z.infer<typeof projectAssetSchema>
// 字幕使用成片时间，不是某一份原素材的时间。单条字幕不依赖生成任务。
export const subtitleSchema = z.object({
  id,
  text: z.string().trim().min(1).max(200),
  start: z.number().finite().nonnegative(),
  // 工程最多200段，每段最多3600秒，与现有工程容量一致。
  end: z.number().finite().positive().max(200 * 3600),
  fontSize: z.number().int().min(12).max(72),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  // 文本框左上角相对成片画面的坐标；缺省仍使用原来的底部居中布局。
  position: z.object({ x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1) }).strict().optional(),
}).strict().refine(s => s.start < s.end, { message: '字幕开始时间必须早于结束时间' })
export type Subtitle = z.infer<typeof subtitleSchema>
export type SubtitlePosition = NonNullable<Subtitle['position']>
const audioFields = {
  assetId: id, name: z.string().trim().min(1).max(80),
  duration: z.number().finite().positive().max(3600), volume: z.number().finite().min(0).max(1),
}
export const projectAudioSchema = z.object({
  ...audioFields,
  // 旧工程缺少这三个值时，含义仍是从0秒播放完整音乐。
  start: z.number().finite().min(0).max(720000).optional(),
  sourceStart: z.number().finite().nonnegative().optional(),
  sourceEnd: z.number().finite().positive().optional(),
}).strict().refine(a => (a.sourceStart ?? 0) < (a.sourceEnd ?? a.duration) &&
  (a.sourceEnd ?? a.duration) <= a.duration, { message: '音频保留范围无效' })
export type ProjectAudio = z.infer<typeof projectAudioSchema>
// 在消费旧JSON的边界补默认值，不改写数据库里的旧工程。
export function getAudioClip(audio: ProjectAudio) {
  return { ...audio, start: audio.start ?? 0, sourceStart: audio.sourceStart ?? 0,
    sourceEnd: audio.sourceEnd ?? audio.duration }
}
// 片段ID区分同一首音乐的多次引用；start属于成片，sourceStart/sourceEnd属于原音乐。
export const audioClipSchema = z.object({
  ...audioFields, id,
  start: z.number().finite().min(0).max(720000),
  sourceStart: z.number().finite().nonnegative(),
  sourceEnd: z.number().finite().positive(),
}).strict().refine(a => a.sourceStart < a.sourceEnd && a.sourceEnd <= a.duration,
  { message: '音频保留范围无效' })
export type AudioClip = z.infer<typeof audioClipSchema>
export function audioClipEnd(clip: AudioClip) {
  return clip.start + clip.sourceEnd - clip.sourceStart
}
// 单轨暂不混音：允许相邻或留空，但不允许覆盖另一段。排序副本，不改变正式状态。
export function hasAudioOverlap(clips: AudioClip[]) {
  const sorted = [...clips].sort((a, b) => a.start - b.start)
  return sorted.some((clip, index) => index > 0 && clip.start < audioClipEnd(sorted[index - 1]!))
}
export function getSnapshotAudioClips(s: { audioClips?: AudioClip[]; backgroundAudio?: ProjectAudio | null }): AudioClip[] {
  // 明确保存的空数组优先，不能在删空后又复活旧backgroundAudio。
  return s.audioClips ?? (s.backgroundAudio
    ? [{ ...getAudioClip(s.backgroundAudio), id: `legacy-audio-${s.backgroundAudio.assetId}` }]
    : [])
}
export const projectSnapshotSchema = z.object({
  // 兼容旧快照的首素材字段。新逻辑根据assets集合校验，不把它当作当前选中素材。
  assetId: id.nullable(),
  assets: z.array(projectAssetSchema).max(10).optional(),
  clips: z.array(z.object({
    id, assetId: id, sourceStart: z.number().finite().nonnegative(), sourceEnd: z.number().finite().positive(),
    // 缺省仍为原声100%；不重写旧JSON，也不把静音0当作缺省值。
    volume: z.number().finite().min(0).max(1).optional(),
  }).strict()).max(200),
  selectedClipId: id.nullable(),
  // 旧工程没有此字段，编辑器读取时补空数组；不需要迁移旧JSON。
  subtitles: z.array(subtitleSchema).max(100).optional(),
  backgroundAudio: projectAudioSchema.nullable().optional(),
  audioClips: z.array(audioClipSchema).max(100).optional(),
}).strict().superRefine((s, ctx) => {
  const audio = getSnapshotAudioClips(s)
  if (new Set(audio.map(a => a.id)).size !== audio.length || hasAudioOverlap(audio) ||
    audio.some(a => a.assetId !== audio[0]?.assetId || a.duration !== audio[0]?.duration)) {
    ctx.addIssue({ code: 'custom', message: '音频片段必须引用同一素材、ID唯一且不能重叠' })
  }
  const ids = new Set(s.clips.map(c => c.id))
  const assets = getSnapshotAssets(s)
  const assetIds = new Set(assets.map(a => a.id))
  if (new Set(s.subtitles?.map(t => t.id)).size !== (s.subtitles?.length ?? 0) ||
    ids.size !== s.clips.length || (s.selectedClipId !== null && !ids.has(s.selectedClipId)) ||
    assetIds.size !== assets.length || (s.assets && s.assetId !== (assets[0]?.id ?? null)) ||
    s.clips.some(c => {
      const asset = assets.find(a => a.id === c.assetId)
      return !asset || c.sourceEnd > 3600 || c.sourceEnd <= c.sourceStart ||
        (asset.duration !== null && c.sourceEnd > asset.duration)
    })) {
    ctx.addIssue({ code: 'custom', message: '项目片段、素材或选中项无效' })
  }
})
// 旧项目没有素材集合，读取时补成一个素材，不改数据库里的旧JSON。
export function getSnapshotAssets(s: { assetId: string | null; assets?: ProjectAsset[] }): ProjectAsset[] {
  return s.assets ?? (s.assetId ? [{ id: s.assetId, name: '视频素材', duration: null }] : [])
}
export type ProjectSnapshot = z.infer<typeof projectSnapshotSchema>
export const editorProjectSchema = z.object({
  id, name: z.string().trim().min(1).max(80), version: z.number().int().positive(), snapshot: projectSnapshotSchema,
})
export type EditorProject = z.infer<typeof editorProjectSchema>
export type ProjectInput = { name: string; snapshot: ProjectSnapshot }

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await authenticatedFetch(`/api/projects${path}`, init)
  if (response.status === 401) {
    throw new Error('登录已过期，请重新登录后保存')
  }
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '编辑项目请求失败')
  }
  return data
}
export async function getEditorProject(id: string, signal?: AbortSignal) {
  return editorProjectSchema.parse(await request(`/${encodeURIComponent(id)}`, { signal }))
}
export async function saveEditorProject(input: ProjectInput, existing?: { id: string; version: number }) {
  return editorProjectSchema.parse(await request(existing ? `/${encodeURIComponent(existing.id)}` : '', {
    method: existing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(existing ? { ...input, version: existing.version } : input),
  }))
}
export async function getEditorProjectList() {
  return z.array(z.object({ id, name: z.string(), version: z.number().int().positive(), updatedAt: z.string() })).parse(await request(''))
}
export async function deleteEditorProject(id: string, version: number) {
  await request(`/${encodeURIComponent(id)}?version=${version}`, { method: 'DELETE' })
}
