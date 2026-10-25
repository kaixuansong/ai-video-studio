import { z } from 'zod'

const id = z.string().min(1).max(200)
const projectAssetSchema = z.object({
  id, name: z.string().min(1).max(80), duration: z.number().finite().positive().max(3600).nullable(),
}).strict()
export type ProjectAsset = z.infer<typeof projectAssetSchema>
export const projectSnapshotSchema = z.object({
  // 兼容旧快照的首素材字段。新逻辑根据assets集合校验，不把它当作当前选中素材。
  assetId: id.nullable(),
  assets: z.array(projectAssetSchema).max(10).optional(),
  clips: z.array(z.object({
    id, assetId: id, sourceStart: z.number().finite().nonnegative(), sourceEnd: z.number().finite().positive(),
  }).strict()).max(200),
  selectedClipId: id.nullable(),
}).strict().superRefine((s, ctx) => {
  const ids = new Set(s.clips.map(c => c.id))
  const assets = getSnapshotAssets(s)
  const assetIds = new Set(assets.map(a => a.id))
  if (ids.size !== s.clips.length || (s.selectedClipId !== null && !ids.has(s.selectedClipId)) ||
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
  const response = await fetch(`/api/projects${path}`, init)
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '编辑项目请求失败')
  }
  return data
}
export async function getEditorProject(id: string) {
  return editorProjectSchema.parse(await request(`/${encodeURIComponent(id)}`))
}
export async function saveEditorProject(input: ProjectInput, existing?: { id: string; version: number }) {
  return editorProjectSchema.parse(await request(existing ? `/${encodeURIComponent(existing.id)}` : '', {
    method: existing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(existing ? { ...input, version: existing.version } : input),
  }))
}
export async function getEditorProjectList() {
  return z.array(z.object({ id, name: z.string(), updatedAt: z.string() })).parse(await request(''))
}
