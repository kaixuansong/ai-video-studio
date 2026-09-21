<template>
  <div class="editor-page">
    <header class="editor-header">
      <button type="button" @click="backToCreate">
        返回创作
      </button>
      <span>未命名项目</span>
      <button type="button">
        导出
      </button>
    </header>
    <div class="editor-workspace">
      <aside class="material-panel">
        素材区
      </aside>
      <main class="preview-panel">
        <video 
          src="/mock/demo-video.mp4"
          v-if="selectedMessage"
          class="preview-video"
          controls
        >
        </video>
        <span v-else>暂未找到对应的视频</span>
      </main>
      <aside class="property-panel">
        属性设置区
      </aside>
    </div>
    <section class="timeline-panel">
      时间线区域
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter ,useRoute} from 'vue-router';
import { useCreationHistoryStore } from '@/stores/creationHistory';
const router=useRouter()
const route=useRoute()
const creationHistoryStore=useCreationHistoryStore()
const projectId=String(route.params.projectId)
const messageId = Number(projectId.replace('mock-', ''))

const selectedMessage=computed(()=>{
  //当 Store 中对应消息变化时，selectedMessage 会自动更新。
  // “Store 提供查询方法，组件负责展示”的模式是前端开发的标准规范。
  return creationHistoryStore.getMessageById(messageId)
})


function backToCreate(){
  void router.push('/create')
}
</script>

<style scoped>
.editor-page{
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #f4f5f7;
}
.editor-header{
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 56px;
  padding: 0 20px;
  background: white;
  border-bottom: 1px solid #e5e7eb;
  flex-shrink: 0;
}
.editor-workspace{
  display: flex;
  flex: 1;
  min-height: 0;
}
.material-panel{
  width: 220px;
  padding: 16px;
  background: wheat;
  border-right: 1px solid #e5e7eb;
}
.preview-panel{
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 32px;
  background: #9da0a5;
}
.preview-video{
  max-width: 100%;
  max-height: 100%;
  border-radius: 8px;
}
.property-panel{
  width: 260px;
  padding: 16px;
  background: white;
  border-left: 1px solid #e5e7eb;
}
.timeline-panel{
  height:220px;
  padding: 16px;
  background: white;
  border-top: 1px solid #e5e7eb;
  flex-shrink: 0;
}
</style>
