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
}
// 用户的一次提交
export type ConversationTurn = {
  id: string
  prompt: string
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