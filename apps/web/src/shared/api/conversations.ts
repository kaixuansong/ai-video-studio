import { authenticatedFetch } from './auth'
import type {
  VideoRatio,
  VideoTaskStatus,
} from './videoTasks'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'
import { creationRunSchema, type CreationRun } from './creationRuns'
import { videoResultReviewSchema, type VideoResultReview } from './videoResultReview'
import { imageObservationSchema, type ImageObservation } from './imageObservation'
export type CreationMode = 'agent' | 'video'
export type AgentAction = 'reply' | 'prepare_video' | 'generate_video' | 'prepare_image'
const referenceImageSchema = z.object({
  turnId: z.string().min(1), status: z.enum(['processing', 'succeeded', 'failed', 'unconfirmed']),
  assetId: z.string().min(1).nullable(), errorMessage: z.string().nullable(),
}).refine(value => value.status !== 'succeeded' || value.assetId !== null, '成功的参考图缺少资产')
export type ReferenceImage = z.infer<typeof referenceImageSchema>
export type ReferenceImageFields = { imagePrompt?: string | null; referenceImage?: ReferenceImage | null }
// 引用快照由后端从成功任务读取；客户端提交时只发送sourceTaskId。
const videoReferenceSchema = z.object({
  sourceTaskId: z.string().min(1), sourceTurnId: z.string().min(1), prompt: z.string().min(1),
  ratio: z.enum(['16:9', '9:16', '1:1']), firstFrameAssetId: z.string().min(1).nullable(),
})
export type VideoReference = z.infer<typeof videoReferenceSchema>
export type AgentExecutionState = 'idle' | 'submitted' | 'unconfirmed'
export type AgentResultState = 'idle' | 'processing' | 'completed' | 'failed'
// 可选是为了兼容旧接口/旧历史；新接口会明确返回这些字段。
export type AgentResultFields = {
  resultSummary?: string | null
  resultSummaryError?: string | null
  resultSummaryState?: AgentResultState
  canSummarizeResult?: boolean
  resultReview?: VideoResultReview | null
  imageObservation?: ImageObservation | null
}
// 左侧历史栏只需要这些字段
export type ConversationSummary = {
  id: string
  title: string
  updatedAt: string
}
// 一次视频生成任务
export type ConversationTask = {
  id: string
  status: VideoTaskStatus
  ratio: VideoRatio
  duration: number
  resolution: string
  videoUrl: string | null
  errorMessage: string | null
  createdAt: string
  asset: {
    id: string
  } | null
}
// 用户的一次提交
export type ConversationTurn = AgentResultFields & ReferenceImageFields & {
  isImageReply?: boolean // 参考图回复使用简短回执展示，不是新的创作运行。
  run?: CreationRun | null
  id: string
  firstFrameAssetId?: string | null
  videoReference?: VideoReference | null
  prompt: string

  // 从历史接口读取已经保存的模型回复。
  // null 表示这轮还没有保存回复。
  assistantContent: string | null
  // null 表示仅沟通；有值才是经过后端校验的生成描述。
  generationPrompt: string | null
  action: AgentAction | null
  executionState: AgentExecutionState
  executionError: string | null

  mode: CreationMode
  ratio: VideoRatio
  createdAt: string
  generationTasks: ConversationTask[]
}
// 一条完整对话
export type ConversationDetail = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turns: ConversationTurn[]
}
// 创建对话、追加轮次时提交的数据
export type SaveConversationInput = {
  autonomyConsent?: 'one_image_one_video_4s' | 'one_image_one_video_selected'
  settings?: import('./videoTasks').VideoSettings
  prompt: string
  firstFrameAssetId?: string | null
  sourceTaskId?: string // 只允许引用当前已有对话的成功视频。
  sourceImageTurnId?: string // 本对话待采用参考图的来源轮次；旧流程由服务端在保存新轮次时停止。
  imageReply?: boolean
  replyImageTurnId?: string
  mode: CreationMode
  ratio: VideoRatio
  // 只表示用户从已告知范围的界面发送；模型仍需判断是否真的要生成。
}

// 第一次提交后，后端返回的新对话
export type CreateConversationResponse = {
  id: string
  title: string
  updatedAt: string
  turns: {
    run?: CreationRun | null
    id: string
    prompt: string
    mode: CreationMode
    ratio: VideoRatio
    firstFrameAssetId?: string | null
    createdAt: string
  }[]
}

// 在已有对话中继续提交后，后端返回的新轮次
export type AddConversationTurnResponse = {
  run?: CreationRun | null
  id: string
  conversationId: string
  prompt: string
  firstFrameAssetId?: string | null
  videoReference?: VideoReference | null
  mode: CreationMode
  ratio: VideoRatio
  createdAt: string
  updatedAt: string
}

// 场景：创建页打开或刷新时，读取左侧历史列表
export async function getConversationList():Promise<ConversationSummary[]>{
    const response = await authenticatedFetch('/api/conversations')
    if (response.status === 401) {
      throw new Error('登录已过期，请重新登录')
    }
    if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `读取历史列表失败：${response.status}`,
    )
  }
   return (
    await response.json()
  ) as ConversationSummary[]
}
// 场景：用户点击“新对话”后第一次提交内容
export async function createConversation(
  input: SaveConversationInput,
): Promise<CreateConversationResponse> {
  const response = await authenticatedFetch('/api/conversations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  })

  if (response.status === 401) {
    throw new Error('登录已过期，请重新登录')
  }

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `创建对话失败：${response.status}`,
    )
  }

  return (
    await response.json()
  ) as CreateConversationResponse
}

// 场景：当前已经有对话，用户继续提交下一条内容
export async function addConversationTurn(
  conversationId: string,
  input: SaveConversationInput,
): Promise<AddConversationTurnResponse> {
  const response = await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    },
  )

  if (response.status === 401) {
    throw new Error('登录已过期，请重新登录')
  }

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `添加对话轮次失败：${response.status}`,
    )
  }

  const data = await response.json() as AddConversationTurnResponse
  return { ...data, run: data.run == null ? null : creationRunSchema.parse(data.run), videoReference: data.videoReference == null ? null : videoReferenceSchema.parse(data.videoReference) }
}

// 场景：用户点击历史记录后，读取该对话的全部内容
export async function getConversationDetail(
  conversationId: string,
): Promise<ConversationDetail>{
    const response = await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  )
  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `读取对话详情失败：${response.status}`,
    )
  }

  const data = await response.json() as ConversationDetail
  return { ...data, turns: data.turns.map(turn => ({ ...turn,
    run: turn.run == null ? null : creationRunSchema.parse(turn.run),
    videoReference: turn.videoReference == null ? null : videoReferenceSchema.parse(turn.videoReference),
    imageObservation: turn.imageObservation == null ? null : imageObservationSchema.parse(turn.imageObservation),
  })) }
}
export async function deleteConversation(id: string): Promise<void> {
  const response = await authenticatedFetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.message === 'string' ? error.message : '删除创作记录失败，请稍后重试')
  }
}

export async function deleteConversationTurn(conversationId:string,turnId:string):Promise<void>{
  // 这里返回 Promise<void>，是因为后端成功后返回的是 204 No Content，没有 JSON 数据需要解析。
  const response=await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}`,
    {
      method:'DELETE'
    }
  )
  if(!response.ok){
    const errorText=await response.text()
    throw new Error(errorText||`删除创作内容失败：${response.status}`)
  }
}
export type ConversationReply = AgentResultFields & ReferenceImageFields & {
  turnId: string
  assistantContent: string
  generationPrompt: string | null
  action: AgentAction | null
  executionState: AgentExecutionState
  executionError: string | null
  task: { taskId: string; status: VideoTaskStatus } | null
}

// SSE done和主动确认共用同一份结果校验；绝不靠正文猜动作。
function parseConversationReply(value: unknown, turnId: string): ConversationReply {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('回复格式不正确')
  const data = value as Record<string, unknown>
  if (data.turnId !== turnId || typeof data.assistantContent !== 'string' || !data.assistantContent.trim()) {
    throw new Error('回复轮次或正文不正确')
  }
  if (data.generationPrompt !== null && (typeof data.generationPrompt !== 'string' ||
    !data.generationPrompt.trim() || data.generationPrompt.length > 4000)) throw new Error('生成描述格式不正确')
  if (data.action !== null && !['reply', 'prepare_video', 'generate_video', 'prepare_image'].includes(data.action as string)) {
    throw new Error('缺少有效动作，不能将回复直接用于生成')
  }
  if (data.action === 'prepare_image' && (typeof data.imagePrompt !== 'string' || !data.imagePrompt.trim())) throw new Error('参考图方案缺少画面描述')
  if (!['idle', 'submitted', 'unconfirmed'].includes(data.executionState as string) ||
      (data.executionError !== null && typeof data.executionError !== 'string')) throw new Error('执行状态不正确')
  let task: ConversationReply['task'] = null
  if (data.task !== null) {
    if (!data.task || typeof data.task !== 'object') throw new Error('视频任务格式不正确')
    const result = data.task as Record<string, unknown>
    if (typeof result.taskId !== 'string' || !result.taskId ||
        !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(result.status as string)) {
      throw new Error('视频任务格式不正确')
    }
    task = { taskId: result.taskId, status: result.status as VideoTaskStatus }
  }
  if ((data.resultSummary != null && typeof data.resultSummary !== 'string') ||
      (data.resultSummaryError != null && typeof data.resultSummaryError !== 'string') ||
      (data.resultSummaryState !== undefined && !['idle', 'processing', 'completed', 'failed'].includes(data.resultSummaryState as string)) ||
      (data.canSummarizeResult !== undefined && typeof data.canSummarizeResult !== 'boolean')) {
    throw new Error('工具结果说明格式不正确')
  }
  return {
    turnId, assistantContent: data.assistantContent,
    imagePrompt: data.imagePrompt == null ? null : z.string().min(1).max(4000).parse(data.imagePrompt),
    referenceImage: data.referenceImage == null ? null : parseReferenceImage(data.referenceImage, turnId),
    generationPrompt: data.generationPrompt as string | null,
    action: data.action as AgentAction | null,
    executionState: data.executionState as AgentExecutionState,
    executionError: data.executionError as string | null,
    task,
    resultSummary: (data.resultSummary as string | null | undefined) ?? null,
    resultSummaryError: (data.resultSummaryError as string | null | undefined) ?? null,
    resultSummaryState: (data.resultSummaryState as AgentResultState | undefined) ?? 'idle',
    canSummarizeResult: data.canSummarizeResult === true,
    resultReview: data.resultReview == null ? null : videoResultReviewSchema.parse(data.resultReview),
    imageObservation: data.imageObservation == null ? null : imageObservationSchema.parse(data.imageObservation),
  }
}

function parseReferenceImage(value: unknown, turnId: string): ReferenceImage {
  const image = referenceImageSchema.parse(value)
  if (image.turnId !== turnId) throw new Error('参考图不属于当前轮次')
  return image
}

// POST是一次生图许可；GET仅重读，不允许网络恢复时自动重发付费请求。
export async function requestReferenceImage(conversationId: string, turnId: string, method: 'GET' | 'POST', signal?: AbortSignal): Promise<ReferenceImage | null> {
  const response = await authenticatedFetch(`/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/image`, { method, signal })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : `参考图请求失败：${response.status}`)
  }
  return data === null ? null : parseReferenceImage(data, turnId)
}

// 请求Agent总结真实终态。POST会调用文本模型，但绝不创建/重试视频任务。
export async function requestAgentResult(conversationId: string, turnId: string): Promise<ConversationReply> {
  const response = await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/result`,
    { method: 'POST' },
  )
  if (!response.ok) throw new Error(`请求Agent结果说明失败：${response.status}`)
  return parseConversationReply(await response.json(), turnId)
}

// 仅用户点击确认时POST；读取历史和收到done不会调用此方法。
export async function confirmAgentGeneration(conversationId: string, turnId: string): Promise<ConversationReply> {
  const response = await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/generate`,
    { method: 'POST' },
  )
  if (!response.ok) throw new Error(`确认生成失败：${response.status}`)
  return parseConversationReply(await response.json(), turnId)
}

// 为已经保存的轮次请求回复，不重复创建用户消息。
export async function requestConversationReply(
  conversationId: string,
  turnId: string,
  options: {
    signal: AbortSignal
    onDelta: (text: string) => void
  },
): Promise<ConversationReply> {
  const response = await authenticatedFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/reply`,
    {
      method: 'POST',
      // 告诉 Controller：本次需要文字流。
      headers: { Accept: 'text/event-stream' },

      // 只控制浏览器接收连接。
      signal: options.signal,
    },
  )

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`请求 Agent 回复失败：${response.status}`)
  }

  if (
    !response.body ||
    !response.headers.get('content-type')?.includes('text/event-stream')
  ) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('后端没有返回预期的文字流')
  }

  // 网络字节 → 文字 → 完整 SSE 事件。
  // 库会处理一个事件被拆成多次传输等情况。
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ onError: 'terminate' }))
    .getReader()

  try {
    while (true) {
      const { value: event, done } = await reader.read()
      if (done) break

      const data = JSON.parse(event.data) as Record<string, unknown> | null

      // 检查事件确实属于当前轮次。
      if (!data || typeof data !== 'object' || data.turnId !== turnId) {
        throw new Error('回复事件的轮次不正确')
      }

      if (event.event === 'delta') {
        if (typeof data.text !== 'string') {
          throw new Error('回复片段格式不正确')
        }

        // 每收到一段文字，就通知页面。
        // 此时 Promise 仍在等待，并没有返回最终结果。
        options.onDelta(data.text)
        continue
      }

      if (event.event === 'done') {
        // 后端已保存决策；若获准直接生成，也已尝试提交并返回真实taskId。
        return parseConversationReply(data, turnId)
      }

      if (event.event === 'error') {
        throw new Error(
          typeof data.message === 'string'
            ? data.message
            : 'Agent 回复失败，请稍后查看历史记录',
        )
      }

      throw new Error('收到了无法识别的回复事件')
    }

    // 连接结束不代表成功，必须收到 done。
    throw new Error('未收到回复完成确认，请稍后重新打开此对话查看结果')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
