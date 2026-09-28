import { ref } from 'vue'
import { defineStore } from 'pinia'
import {
  getConversationList,
  getConversationDetail,
  type ConversationSummary,
} from '@/shared/api/conversations'

type StoredMessage = {
  id: string
  content: string
  imageUrl: string
  videoUrl: string
  turnId: string | null
  mode: 'agent' | 'video'
  status:
  | 'queued'
  | 'running'
  | 'cancelled'
  | 'succeeded'
  | 'failed'
  ratio: '16:9' | '9:16' | '1:1'
}
type Conversation=ConversationSummary & {
  messages: StoredMessage[]
}

export const useCreationHistoryStore = defineStore(
  'creation-history',
  () => {

    const conversations = ref<Conversation[]>([])
    // 当前正在查看的对话ID
    const activeConversationId = ref<string | null>(null)

  async function loadConversations() {
  // 场景：用户刷新页面后，Pinia 内存已经清空，
  // 需要重新从数据库读取左侧历史列表
  const conversationList = await getConversationList()

  conversations.value = conversationList.map(
    (item) => ({
      ...item,

      // 历史列表接口只返回标题等摘要，
      // 完整消息会在用户点击历史记录时再请求,懒加载。conversationList中只有对话，
      // 但conversations还需要messages
      messages: [],
    }),
  )
}

  async function loadConversation(
  conversationId: string,
) {
  // 场景：用户点击左侧历史项，需要从数据库读取完整对话
  const detail = await getConversationDetail(conversationId)

  const messages = detail.turns.map((turn) => {
    // 后端按照 createdAt 从早到晚返回任务。
    // 数组最后一项就是最近一次生成或重新生成的任务。
    const latestTask =
      turn.generationTasks[
        turn.generationTasks.length - 1
      ]

    return {
      // 当前页面旧代码使用 id 查找任务。
      // 有任务时使用任务 ID，没有任务时暂时使用轮次 ID。
      id: latestTask?.id || turn.id,

      turnId: turn.id,
      content: turn.prompt,

      // 参考图片还没有永久上传地址，所以刷新后暂时为空。
      imageUrl: '',

      videoUrl: latestTask?.videoUrl || '',
      mode: turn.mode,

      // 场景：用户提交已经保存，但视频任务创建失败，
      // generationTasks 可能是空数组，此时允许用户重新生成。
      status: latestTask?.status || 'failed',

      ratio: turn.ratio,
    }
  })

  // 找到左侧列表里的这条对话
  const currentConversation =
    conversations.value.find(
      (item) => item.id === conversationId,
    )

  // 把数据库详情暂存在 Pinia，后续切换回来时可以直接读取
  if (currentConversation) {
    currentConversation.messages = messages
  }

  // 只有详情成功加载后才切换当前对话
  activeConversationId.value = conversationId

  return messages
}


    function saveCurrentConversation(messages: StoredMessage[]) {
      // 空白对话不需要保存
      if (messages.length === 0) {
        return
      }

      const currentConversation = conversations.value.find(
        (item) => item.id === activeConversationId.value,
      )

      // 当前对话已经存在，只更新它的消息
      if (currentConversation) {
        currentConversation.messages = [...messages]
        return
      }

      // 当前对话不存在，创建一条新记录
      const id = `local-${Date.now()}`
      const title = messages[0]?.content.slice(0, 12) || '新对话'

      conversations.value.unshift({
        id,
        title,
        updatedAt: new Date().toISOString(),
        messages: [...messages],
      })

      activeConversationId.value = id
    }

    function getCurrentMessages() {
      const currentConversation = conversations.value.find(
        (item) => item.id === activeConversationId.value,
      )

      return currentConversation?.messages || []
    }

    function startNewConversation() {
      activeConversationId.value = null
    }
    function selectConversation(id:string){
        const conversation=conversations.value.find(
            (item)=>item.id===id
        )
        if(!conversation) return
        activeConversationId.value=id
    }
    function getMessageById(id:string){
      for(const conversation of conversations.value){
        const message=conversation.messages.find((item)=>item.id===id)
        if(message){
          return message
        }
      }
      return undefined
    }
    return {
      conversations,
      activeConversationId,
      saveCurrentConversation,
      getCurrentMessages,
      startNewConversation,
      selectConversation,
      getMessageById,
      loadConversations,
      loadConversation
    }
  },
)