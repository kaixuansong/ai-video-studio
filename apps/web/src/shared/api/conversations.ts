import type {
  VideoRatio,
  VideoTaskStatus,
} from './videoTasks'
export type CreationMode = 'agent' | 'video'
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
export type ConversationTurn = {
  id: string
  prompt: string

  // 从历史接口读取已经保存的模型回复。
  // null 表示这轮还没有保存回复。
  assistantContent: string | null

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
  prompt: string
  mode: CreationMode
  ratio: VideoRatio
}

// 第一次提交后，后端返回的新对话
export type CreateConversationResponse = {
  id: string
  title: string
  updatedAt: string
  turns: {
    id: string
    prompt: string
    mode: CreationMode
    ratio: VideoRatio
    createdAt: string
  }[]
}

// 在已有对话中继续提交后，后端返回的新轮次
export type AddConversationTurnResponse = {
  id: string
  conversationId: string
  prompt: string
  mode: CreationMode
  ratio: VideoRatio
  createdAt: string
  updatedAt: string
}

// 场景：创建页打开或刷新时，读取左侧历史列表
export async function getConversationList():Promise<ConversationSummary[]>{
    const response = await fetch('/api/conversations')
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
  const response = await fetch('/api/conversations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  })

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
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    },
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `添加对话轮次失败：${response.status}`,
    )
  }

  return (
    await response.json()
  ) as AddConversationTurnResponse
}

// 场景：用户点击历史记录后，读取该对话的全部内容
export async function getConversationDetail(
  conversationId: string,
): Promise<ConversationDetail>{
    const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  )
  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `读取对话详情失败：${response.status}`,
    )
  }

  return (
    await response.json()
  ) as ConversationDetail
}
export async function deleteConversationTurn(conversationId:string,turnId:string):Promise<void>{
  // 这里返回 Promise<void>，是因为后端成功后返回的是 204 No Content，没有 JSON 数据需要解析。
  const response=await fetch(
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
export type ConversationReply = {
  turnId: string
  assistantContent: string
}

// 为已经保存的轮次请求回复，不重复创建用户消息。
export async function requestConversationReply(
  conversationId: string,
  turnId: string,
): Promise<ConversationReply> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/reply`,
    {
      method: 'POST',
    },
  )

  const data = await response.json().catch(() => null)

  if (!response.ok) {
    const errorMessage = data?.message

    throw new Error(
      typeof errorMessage === 'string'
        ? errorMessage
        : `请求 Agent 回复失败：${response.status}`,
    )
  }

  // 检查返回内容，避免空回复或错误轮次的数据进入页面。
  if (
    data?.turnId !== turnId ||
    typeof data?.assistantContent !== 'string' ||
    !data.assistantContent.trim()
  ) {
    throw new Error('后端返回的 Agent 回复格式不正确')
  }

  return {
    turnId: data.turnId,
    assistantContent: data.assistantContent,
  }
}