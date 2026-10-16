import { ref } from 'vue'
import { defineStore } from 'pinia'
import {
  getConversationDetail,
  getConversationList,
  type ConversationSummary,
  type AgentAction,
  type AgentExecutionState,
  type AgentResultState,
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
    | null
  ratio: '16:9' | '9:16' | '1:1'
  duration: number | null
  agentDraft: {
    prompt: string
    ratio: '16:9' | '9:16' | '1:1'
  } | null

  isCreatingTask: boolean
  requestError: string
  // 真正用于展示的模型回复。
  assistantContent: string | null
  generationPrompt: string | null
  action: AgentAction | null
  executionState: AgentExecutionState
  resultSummary: string | null
  resultSummaryError: string
  resultSummaryState: AgentResultState
  canSummarizeResult: boolean
  isSummarizingResult: boolean
  replyDraft: string
  // 当前浏览器是否正在等待这轮回复。
  isReplying: boolean

  // 文字回复请求失败，不等于视频生成失败。
  replyError: string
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
          assistantContent: turn.assistantContent ?? null,
          // 旧记录没有动作描述，不用普通正文兜底，防止追问被误生成。
          generationPrompt: turn.generationPrompt ?? null,
          action: turn.action ?? null,
          executionState: turn.executionState ?? 'idle',
          resultSummary: turn.resultSummary ?? null,
          resultSummaryError: turn.resultSummaryError ?? '',
          resultSummaryState: turn.resultSummaryState ?? 'idle',
          canSummarizeResult: turn.canSummarizeResult ?? false,
          isSummarizingResult: false,

          // 历史接口只告诉我们已保存的内容，
          // 不能据此判断上一次浏览器请求是否仍在进行。
          isReplying: false,
          replyError: '',

          // 参考图片还没有持久化地址，刷新后暂时无法恢复。
          imageUrl: '',

          videoUrl: latestTask?.asset
            ? `/api/assets/${encodeURIComponent(latestTask.asset.id)}/file`
            : latestTask?.videoUrl || '',
          mode: turn.mode,

          // 轮次已保存但生成任务创建失败时，
          // generationTasks 可能是空数组，页面允许用户重新生成。
          // 没有任务，只能说明暂无任务，不能推断为生成失败
          status: latestTask?.status ?? null,
          ratio: turn.ratio,
          duration: latestTask?.duration ?? null,
          // 没有任务的 Agent 轮次，从原始输入重建用户草稿
          // 处理 agent 模式下 generationTask 还没创建的过渡状态
          agentDraft:
            turn.mode === 'agent' && !latestTask
              ? {
                  prompt: turn.prompt,
                  ratio: turn.ratio,
                }
              : null,

          isCreatingTask: false,
          // 不确定的提交不可通过刷新恢复成可再次执行。
          requestError: turn.executionError || (turn.executionState === 'unconfirmed'
            ? '该目标已提交或结果待确认，不会自动再次生成，请稍后查看历史。' : ''),
          replyDraft: '',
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
