import { ref } from 'vue'
import { defineStore } from 'pinia'
import {
  getConversationDetail,
  getConversationList,
  type ConversationSummary,
} from '@/shared/api/conversations'

export type ConversationMessage = {
  turnId: string
  taskId: string | null
  content: string
  imageUrl: string
  videoUrl: string
  mode: 'agent' | 'video'
  status:
    | 'queued'
    | 'running'
    | 'cancelled'
    | 'succeeded'
    | 'failed'
  ratio: '16:9' | '9:16' | '1:1'
  duration: number | null
}

export const useCreationHistoryStore = defineStore(
  'creation-history',
  () => {
    // Store 只保存左侧栏需要的对话摘要。
    // 完整消息每次都从后端读取，不再在 Pinia 中缓存。
    const conversations = ref<ConversationSummary[]>([])
    const activeConversationId = ref<string | null>(null)

    async function loadConversations() {
      // 场景：打开或刷新创作页，读取左侧历史列表。
      conversations.value = await getConversationList()
    }

    async function loadConversation(
      conversationId: string,
    ): Promise<ConversationMessage[]> {
      // 场景：用户点击某条历史记录，从数据库读取完整对话。
      const detail = await getConversationDetail(
        conversationId,
      )

      const messages = detail.turns.map((turn) => {
        // 后端按时间从早到晚返回任务，
        // 最后一项就是这轮消息最近一次生成的任务。
        const latestTask =
          turn.generationTasks[
            turn.generationTasks.length - 1
          ]

        return {
          turnId: turn.id,
          taskId: latestTask?.id || null,
          content: turn.prompt,

          // 参考图片还没有持久化地址，刷新后暂时无法恢复。
          imageUrl: '',

          videoUrl: latestTask?.asset
            ? `/api/assets/${encodeURIComponent(latestTask.asset.id)}/file`
            : latestTask?.videoUrl || '',
          mode: turn.mode,

          // 轮次已保存但生成任务创建失败时，
          // generationTasks 可能是空数组，页面允许用户重新生成。
          status: latestTask?.status || 'failed',
          ratio: turn.ratio,
          duration: latestTask?.duration ?? null,
        }
      })

      activeConversationId.value = conversationId

      return messages
    }

    function startNewConversation() {
      activeConversationId.value = null
    }

    return {
      conversations,
      activeConversationId,
      loadConversations,
      loadConversation,
      startNewConversation,
    }
  },
)
