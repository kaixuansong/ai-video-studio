import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { CreationRun } from '@/shared/api/creationRuns'
import type { VideoResultReview } from '@/shared/api/videoResultReview'
import type { ImageObservation } from '@/shared/api/imageObservation'
import {
  getConversationDetail,
  getConversationList,
  type ConversationSummary,
  type AgentAction,
  type AgentExecutionState,
  type AgentResultState,
  type ReferenceImageFields,
  type VideoReference,
} from '@/shared/api/conversations'



export type ConversationMessage = ReferenceImageFields & {
  isImageReply?: boolean
  run?: CreationRun | null
  turnId: string
  taskId: string | null
  content: string
  imageUrl: string
  firstFrameAssetId?: string | null
  videoReference?: VideoReference | null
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
  resultReview?: VideoResultReview | null
  imageObservation?: ImageObservation | null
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
          isImageReply: turn.isImageReply ?? false,
          run: turn.run ?? null,
          taskId: latestTask?.id || null,
          content: turn.prompt,
          assistantContent: turn.assistantContent ?? null,
          // 旧记录没有动作描述，不用普通正文兜底，防止追问被误生成。
          generationPrompt: turn.generationPrompt ?? null,
          imagePrompt: turn.imagePrompt ?? null,
          referenceImage: turn.referenceImage ?? null,
          action: turn.action ?? null,
          executionState: turn.executionState ?? 'idle',
          resultSummary: turn.resultSummary ?? null,
          resultSummaryError: turn.resultSummaryError ?? '',
          resultSummaryState: turn.resultSummaryState ?? 'idle',
          resultReview: turn.resultReview ?? null,
          imageObservation: turn.imageObservation ?? null,
          canSummarizeResult: turn.canSummarizeResult ?? false,
          isSummarizingResult: false,

          // 历史接口只告诉我们已保存的内容，
          // 不能据此判断上一次浏览器请求是否仍在进行。
          isReplying: false,
          replyError: '',

          // 只恢复资产引用，不重新上传图片、更不重新创建视频。
          firstFrameAssetId: turn.firstFrameAssetId ?? null,
          videoReference: turn.videoReference ?? null,
          imageUrl: turn.firstFrameAssetId
            ? `/api/assets/${encodeURIComponent(turn.firstFrameAssetId)}/file` : '',

          videoUrl: latestTask?.asset
            ? `/api/assets/${encodeURIComponent(latestTask.asset.id)}/file`
            : latestTask?.videoUrl || '',
          mode: turn.mode,

          // 空任务数组只代表本地尚无记录；不能据此判定远端未创建并自动重发。
          // 没有任务，只能说明暂无任务，不能推断为生成失败
          status: latestTask?.status ?? null,
          ratio: turn.ratio,
          duration: latestTask?.duration ?? null,
          isCreatingTask: false,
          // 不确定的提交不可通过刷新恢复成可再次执行。
          requestError: turn.executionError || (turn.executionState === 'unconfirmed'
            ? '该目标已提交或结果待确认，不会自动再次生成，请稍后查看历史。' : ''),
          replyDraft: '',
        }
      })

      // 这里只读取数据；是否切换当前对话由仍然存活的页面决定，旧回包不能抢走导航状态。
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
