import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { VideoRatio } from '@/shared/api/videoTasks'

// 输入框提交、首页转交和创作页恢复共用同一份数据。
export type CreationDraft = {
  autonomyConsent?: 'one_image_one_video_4s' | 'one_image_one_video_selected'
  settings?: import('@/shared/api/videoTasks').VideoSettings
  imageReply?: true
  replyImageTurnId?: string
  prompt: string
  mode: 'agent' | 'video'
  image: File | null
  ratio: VideoRatio
}

export const useCreationDraftStore = defineStore('creation-draft', () => {
  const draft = ref<CreationDraft | null>(null)

  function saveDraft(data: CreationDraft) {
    draft.value = data
  }

  function takeDraft() {
    const data = draft.value
    draft.value = null
    return data
  }

  return { saveDraft, takeDraft }
})
