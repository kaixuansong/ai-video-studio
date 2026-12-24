import { authenticatedFetch } from './auth'
import { z } from 'zod'
import type { VideoSettings } from './videoTasks'

const generationsSchema = z.array(z.object({
  id: z.string().min(1), conversationId: z.string().min(1), prompt: z.string().min(1),
  ratio: z.enum(['16:9', '9:16', '1:1']), claimed: z.boolean(), error: z.string().nullable(),
  firstFrameAssetId: z.string().min(1).nullable().optional(),
  reference: z.object({ sourceTurnId: z.string().min(1), sourceTaskId: z.string().min(1),
    prompt: z.string().min(1), ratio: z.enum(['16:9', '9:16', '1:1']),
    firstFrameAssetId: z.string().min(1).nullable().optional() }).nullable().optional(),
  task: z.object({ id: z.string().min(1), status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
    assetId: z.string().nullable(), duration: z.number().positive(), resolution: z.string().optional(), error: z.string().nullable() }).nullable(),
}))
export type EditorGeneration = z.infer<typeof generationsSchema>[number]
// 本地来源标签用于展示；提交时只发送id，原方案由后端按项目查询。
export type EditorGenerationSource = Pick<EditorGeneration, 'id' | 'prompt' | 'ratio' | 'firstFrameAssetId'>

// GET只恢复项目内的建议和结果；只有确认按钮才POST，不在读取失败后重发创建。
export async function requestEditorGenerations(projectId: string, signal: AbortSignal, turnId?: string, settings?: VideoSettings) {
  const response = await authenticatedFetch(`/api/editor-agent/projects/${encodeURIComponent(projectId)}/generations${turnId ? `/${encodeURIComponent(turnId)}` : ''}`, {
    signal, ...(turnId ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings ? { consent: 'single_video_selected', settings } : { consent: 'single_video_4s' }) } : {}),
  })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '读取项目创作记录失败')
  }
  return generationsSchema.parse(data)
}
