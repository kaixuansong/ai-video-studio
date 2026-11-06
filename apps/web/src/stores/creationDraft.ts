import { ref } from "vue";
import { defineStore } from "pinia";

type VideoRatio='16:9'|'9:16'|'1:1'
export type CreationDraft={
  autonomyConsent?: 'one_image_one_video_5s'
    prompt:string
    mode: 'agent' | 'video'
    image: File | null
    ratio: VideoRatio
}
export const useCreationDraftStore=defineStore(
    'creation-draft',
    ()=>{
        const draft=ref<CreationDraft|null>(null)
        function saveDraft(data:CreationDraft){
            draft.value=data
        }
        function takeDraft(){
            const data=draft.value
            draft.value=null
            return data
        }
        return{
            saveDraft,
            takeDraft
        }
    }
)
