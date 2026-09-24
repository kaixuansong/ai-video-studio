import { ref } from 'vue'
import { defineStore } from 'pinia'


type StoredMessage = {
  id: string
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
}
type Conversation={
    id:number
    title:string
    messages:StoredMessage[]
}

export const useCreationHistoryStore = defineStore(
  'creation-history',
  () => {

    const conversations = ref<Conversation[]>([])
    // 当前正在查看的对话ID
    const activeConversationId = ref<number | null>(null)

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
      const id = Date.now()
      const title = messages[0]?.content.slice(0, 12) || '新对话'

      conversations.value.unshift({
        id,
        title,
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
    function selectConversation(id:number){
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
      getMessageById
    }
  },
)