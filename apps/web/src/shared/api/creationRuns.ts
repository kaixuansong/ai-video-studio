import { z } from 'zod'
import { imageObservationSchema } from './imageObservation'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { videoResultReviewSchema } from './videoResultReview'

const streamIdSchema = z.string().regex(/^\d+-\d+$/)
const runTextEventSchema = z.union([
  z.object({ id: streamIdSchema, type: z.enum(['draft', 'delta']), turnId: z.string(), phase: z.enum(['planning', 'summary']), text: z.string() }),
  z.object({ id: streamIdSchema, type: z.literal('end'), turnId: z.string(), phase: z.enum(['planning', 'summary']) }),
  z.object({ id: streamIdSchema, type: z.literal('snapshot'), turnId: z.string(), expired: z.boolean().optional(),
    draft: z.object({ phase: z.enum(['planning', 'summary']), text: z.string() }).nullable() }),
])
export type RunTextEvent = z.infer<typeof runTextEventSchema>
export type RunTextDraft = { phase: 'planning' | 'summary'; text: string }

const taskBriefSchema = z.object({
  version: z.literal(1), rootTurnId: z.string().min(1), revision: z.number().int().positive(),
  updatedByTurnId: z.string().min(1), goal: z.string().min(1).max(500), goalSourceTurnId: z.string().min(1),
  requirements: z.array(z.object({ key: z.string().min(1).max(40), text: z.string().min(1).max(500),
    sourceTurnId: z.string().min(1) })).max(16),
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
  sourceVideoContext: sourceVideoContextSchema.nullable().optional(),
  status: z.enum(['queued', 'running', 'awaiting_image_approval', 'waiting_video', 'needs_input', 'completed', 'failed', 'stopped', 'unconfirmed']),
  policy: z.object({ maxImages: z.literal(1), maxVideos: z.literal(1), maxDecisions: z.literal(4), duration: z.literal(5) }),
  decisionCount: z.number().int().min(0).max(4), stopRequested: z.boolean(), message: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
  steps: z.array(z.object({ id: z.string(), action: z.enum(['prepare_image', 'generate_video']), text: z.string(),
    status: z.enum(['running', 'succeeded', 'failed', 'unconfirmed']), assetId: z.string().optional(), approvedAt: z.string().optional(), taskId: z.string().optional(), error: z.string().optional() })),
})
export type CreationRun = z.infer<typeof creationRunSchema>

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

// 同一次订阅在断流后携带已应用游标重连；离页取消则退出，永不重发生成。
export async function observeCreationRunText(conversationId: string, turnId: string,
  options: { signal: AbortSignal; onEvent: (event: RunTextEvent) => void;
    onConnected?: () => void; onConnectionError?: (message: string) => void }): Promise<void> {
  let cursor: string | undefined
  let retryDelay = 1000
  while (!options.signal.aborted) {
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      if (cursor !== undefined) headers['Last-Event-ID'] = String(cursor)
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/run/events`,
        { headers, signal: options.signal })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel()
        throw new Error('实时文字连接不可用')
      }
      const reader = response.body.pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream({ onError: 'terminate' })).getReader()
      const cancelRead = () => { void reader.cancel().catch(() => undefined) }
      options.signal.addEventListener('abort', cancelRead, { once: true })
      try {
        if (options.signal.aborted) return
        options.onConnected?.()
        while (!options.signal.aborted) {
          const { value: event, done } = await reader.read()
          if (done) throw new Error('实时文字连接已结束')
          if (options.signal.aborted) return
          if (event.event !== 'text') throw new Error('实时文字事件不正确')
          const data = runTextEventSchema.parse(JSON.parse(event.data))
          if (data.turnId !== turnId || event.id !== String(data.id)) throw new Error('实时文字事件归属或游标不匹配')
          // Redis ID是“毫秒-序号”，不能用字符串字典序比较。
          // 快照是完整替换（含缓存过期重置），其他事件才按已应用游标去重。
          if (data.type !== 'snapshot' && cursor !== undefined && !isNewerStreamId(data.id, cursor)) continue
          options.onEvent(data)
          cursor = data.id // 页面合并成功后才推进，而不是网络刚收到时推进。
          retryDelay = 1000
        }
      } finally {
        options.signal.removeEventListener('abort', cancelRead)
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
    } catch {
      if (options.signal.aborted) return
      options.onConnectionError?.('实时文字连接已断开，正在重连；已接收内容保留，任务继续执行。')
    }
    await waitForReconnect(retryDelay, options.signal)
    retryDelay = Math.min(retryDelay * 2, 8000)
  }
}

function isNewerStreamId(id: string, cursor: string) {
  const [time, sequence] = id.split('-').map(BigInt)
  const [previousTime, previousSequence] = cursor.split('-').map(BigInt)
  return time! > previousTime! || time === previousTime && sequence! > previousSequence!
}

// 退避等待也可以被离页取消，不留下重连定时器。
function waitForReconnect(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}
