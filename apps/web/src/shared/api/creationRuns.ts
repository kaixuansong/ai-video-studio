import { z } from 'zod'
import { imageObservationSchema } from './imageObservation'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { videoResultReviewSchema } from './videoResultReview'

const runTextEventSchema = z.union([
  z.object({ type: z.enum(['draft', 'delta']), turnId: z.string(), phase: z.enum(['planning', 'summary']), text: z.string() }),
  z.object({ type: z.literal('end'), turnId: z.string(), phase: z.enum(['planning', 'summary']) }),
])
export type RunTextEvent = z.infer<typeof runTextEventSchema>
export type RunTextDraft = { phase: 'planning' | 'summary'; text: string }

const taskBriefSchema = z.object({
  version: z.literal(1), rootTurnId: z.string().min(1), revision: z.number().int().positive(),
  updatedByTurnId: z.string().min(1), goal: z.string().min(1).max(500), goalSourceTurnId: z.string().min(1),
  requirements: z.array(z.object({ key: z.string().min(1).max(40), text: z.string().min(1).max(500),
    sourceTurnId: z.string().min(1) })).max(16),
})

const videoSearchSchema = z.object({
  keywords: z.array(z.string()), totalVideos: z.number().int().nonnegative(), observedVideos: z.number().int().nonnegative(),
  matches: z.array(z.object({
    taskId: z.string().min(1), sourceTurnId: z.string().min(1), assetId: z.string().min(1), name: z.string(),
    matchedKeywords: z.array(z.string()), missingKeywords: z.array(z.string()),
    evidence: z.array(z.object({ kind: z.enum(['name', 'describe', 'transcribe', 'result_review']), text: z.string(),
      observationTurnId: z.string().optional(), observedAt: z.string().optional() })),
  })).max(5),
})

const sourceVideoContextSchema = z.object({
  taskId: z.string().min(1),
  source: z.object({ sourceTurnId: z.string().min(1), assetId: z.string().min(1), name: z.string() }).nullable(),
  observations: z.array(z.object({ turnId: z.string().min(1), mode: z.enum(['describe', 'transcribe']), content: z.string(),
    question: z.string().optional(), observedAt: z.string().optional(), source: z.literal('result_review').optional() })).max(2),
})

export const creationRunSchema = z.object({
  turnId: z.string().min(1),
  taskBrief: taskBriefSchema.nullable().optional(), // 旧历史没有任务记忆，不触发模型补算。
  videoSearch: videoSearchSchema.nullable().optional(),
  sourceVideoContext: sourceVideoContextSchema.nullable().optional(),
  status: z.enum(['queued', 'running', 'awaiting_image_approval', 'waiting_video', 'needs_input', 'completed', 'failed', 'stopped', 'unconfirmed']),
  policy: z.object({ maxImages: z.literal(1), maxVideos: z.literal(1), maxDecisions: z.literal(4), duration: z.literal(5) }),
  decisionCount: z.number().int().min(0).max(4), stopRequested: z.boolean(), message: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
  steps: z.array(z.object({ id: z.string(), action: z.enum(['prepare_image', 'generate_video']), text: z.string(),
    status: z.enum(['running', 'succeeded', 'failed', 'unconfirmed']), assetId: z.string().optional(), approvedAt: z.string().optional(), taskId: z.string().optional(), error: z.string().optional() })),
})
export type CreationRun = z.infer<typeof creationRunSchema>
export type VideoSearchMatch = NonNullable<CreationRun['videoSearch']>['matches'][number]

const snapshotSchema = z.object({
  run: creationRunSchema, assistantContent: z.string().nullable(), generationPrompt: z.string().nullable(),
  imagePrompt: z.string().nullable().optional(),
  resultSummary: z.string().nullable().optional(), resultSummaryError: z.string().nullable().optional(),
  resultSummaryState: z.enum(['idle', 'processing', 'completed', 'failed']).optional(),
  resultReview: videoResultReviewSchema.nullable().optional(),
  imageObservation: imageObservationSchema.nullable().optional(),
  referenceImage: z.object({ turnId: z.string(), status: z.enum(['processing', 'succeeded', 'failed', 'unconfirmed']), assetId: z.string().nullable(), errorMessage: z.string().nullable() }).nullable(),
  task: z.object({ taskId: z.string(), status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']), assetId: z.string().nullable(), duration: z.number() }).nullable(),
})

export type CreationRunAction = 'refresh' | 'stop' | { confirmImageAssetId: string }

// GET只读；停止/确认采用图片是显式POST，刷新不会继续执行。
export async function requestCreationRun(conversationId: string, turnId: string, action: CreationRunAction = 'refresh', signal?: AbortSignal) {
  const confirming = typeof action === 'object'
  const suffix = confirming ? '/confirm-image' : action === 'stop' ? '/stop' : ''
  const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/run${suffix}`,
    { method: action === 'refresh' ? 'GET' : 'POST', signal,
      ...(confirming ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assetId: action.confirmImageAssetId }) } : {}) })
  if (!response.ok) throw new Error(await response.text() || '读取自主创作进度失败')
  const snapshot = snapshotSchema.parse(await response.json())
  if (snapshot.run.turnId !== turnId) throw new Error('自主创作轮次不匹配')
  return snapshot
}

// 被动GET订阅。连接失败只退回原进度查询，不调用任何生成/继续接口。
export async function observeCreationRunText(conversationId: string, turnId: string,
  options: { signal: AbortSignal; onEvent: (event: RunTextEvent) => void }): Promise<void> {
  const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/run/events`,
    { headers: { Accept: 'text/event-stream' }, signal: options.signal })
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel()
    throw new Error('实时文字连接不可用')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ onError: 'terminate' })).getReader()
  try {
    while (true) {
      const { value: event, done } = await reader.read()
      if (done) throw new Error('实时文字连接已结束')
      if (event.event !== 'text') throw new Error('实时文字事件不正确')
      const data = runTextEventSchema.parse(JSON.parse(event.data))
      if (data.turnId !== turnId) throw new Error('实时文字轮次不匹配')
      options.onEvent(data)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
