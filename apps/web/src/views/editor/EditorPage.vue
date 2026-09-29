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
          v-if="selectedTask?.videoUrl"
          :src="selectedTask.videoUrl"
          class="preview-video"
          controls
        >
        </video>
        <span v-else>{{ loadError || '暂未找到对应的视频' }}</span>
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
import { onMounted, ref } from 'vue';
import { useRouter ,useRoute} from 'vue-router';
import {
  getVideoTask,
  type GetVideoTaskResponse,
} from '@/shared/api/videoTasks';
const router=useRouter()
const route=useRoute()
const projectId=String(route.params.projectId)
const taskId = projectId.replace('mock-', '')
const selectedTask=ref<GetVideoTaskResponse | null>(null)
const loadError=ref('')

onMounted(async()=>{
  try {
    // 场景：用户直接打开或刷新编辑器，
    // 根据 URL 中的任务 ID 从后端重新读取视频。
    selectedTask.value=await getVideoTask(taskId)
  } catch (error) {
    loadError.value='读取视频任务失败'
    console.error('读取编辑器视频失败',error)
  }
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
