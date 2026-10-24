import { z } from 'zod'

const id = z.string().min(1).max(200)
export const projectSnapshotSchema = z.object({
  assetId: id.nullable(),
  clips: z.array(z.object({
    id, assetId: id, sourceStart: z.number().finite().nonnegative(), sourceEnd: z.number().finite().positive(),
  }).strict()).max(200),
  selectedClipId: id.nullable(),
}).strict().superRefine((s, ctx) => {
  const ids = new Set(s.clips.map(c => c.id))
  if (ids.size !== s.clips.length || (s.selectedClipId !== null && !ids.has(s.selectedClipId)) ||
    s.clips.some(c => c.assetId !== s.assetId || c.sourceEnd > 3600 || c.sourceEnd <= c.sourceStart)) {
    ctx.addIssue({ code: 'custom', message: '项目片段、素材或选中项无效' })
  }
})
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
