<template>
  <div class="create-page">
    <AppSidebar/>
    <CreationHistoryPanel @new-chat="startNewChat" @select-chat="selectChat"></CreationHistoryPanel>
    <main class="create-content">
      <section class="generation-area" ref="generationArea">
        <div class="generation-stream">
          <!-- 每个输入输出区域 -->
          <div v-for="message in userMessages" :key="message.id" class="conversation">
            <!-- 用户输入区域 -->
            <div class="user-message-row">
              <div class="user-message-content">
                <img v-if="message.imageUrl" class="user-message-image" :src="message.imageUrl" alt="">
                <div class="user-message-text">{{ message.content }}</div>
              </div>
            </div>
            <!-- 模型回复区域 -->
            <div class="model-res">
              <p class="model-reply">{{ message.mode==='agent' ? '已收到创作需求，正在规划视频...':'已提交视频生成任务，正在等待生成...' }}</p>
              <!-- 后续放agent规划 -->
               <div class="agent-plan" v-if="message.mode==='agent'">
                <div class="agent-plan-title">Agent 执行计划</div>
                <ol>
                  <li>分析创作目标和视频风格</li>
                  <li>规划视频分镜</li>
                  <li>生成视频片段</li>
                  <li>生成并匹配背景音乐</li>
                </ol>
               </div>
               <!-- 后续放视频生成任务和生成结果 -->
               <div class="generation-result">
                <div class="task-header">
                  <span>视频生成任务</span>
                  <span class="task-status">{{getStatusText(message.status)}}</span>
                </div>
                <div class="video-placeholder"
                :class="getRatioClass(message.ratio)">
                  <span v-if="message.status==='queued'">任务排队中，请稍候...</span>
                  <span v-else-if="message.status==='running'">视频正在生成，请稍候...</span>
                  <video 
                    v-else-if="message.status==='succeeded'" 
                    :src="message.videoUrl || '/mock/demo-video.mp4'"
                    class="generated-video"
                    controls
                  ></video>
                  <span
                    v-else-if="message.status === 'failed'"
                    class="failed-message"
                  >
                    视频生成失败，请稍后重试
                  </span>
                  <span v-else>已取消生成</span>
                </div>
                <div class="task-footer">
                  <span>{{ message.ratio }} · 15秒</span>
                  <!-- 情况一：任务在执行，显示取消生成按钮 -->
                  <button 
                    v-if="message.status==='queued' || message.status === 'running'" 
                    type="button"
                    @click="cancelTask(message.id)"
                  >
                    取消生成
                  </button>
                  <!-- 情况二：任务生成失败，显示重新生成按钮 -->
                  <button
                    v-if="message.status === 'failed'"
                    type="button"
                    @click="retryTask(message.id)"
                  >
                    重新生成
                  </button>
                  <!-- 任务完成，显示重新生成和进入编辑器 -->
                  <div
                    v-else-if="message.status === 'succeeded'"
                    class="task-actions"
                  >
                  <button
                    type="button"
                    @click="retryTask(message.id)"
                  >
                    重新生成
                  </button>
                   <button
                    class="edit-button"
                    type="button"
                    @click="openEditor(message.id)"
                  >
                    进入编辑器
                  </button>
                  </div>
                </div>
               </div>
            </div>
          </div>
        </div>
      </section>
      <div class="inputComposer-area">
        <InputComposer @submit="handleSubmit"></InputComposer>
      </div>

    </main>
  </div>
  
</template>

<script setup lang="ts">
import { ref,onBeforeUnmount,nextTick,onMounted } from 'vue';
import AppSidebar from '@/components/AppSidebar.vue';
import CreationHistoryPanel from '@/components/CreationHistoryPanel.vue';
import InputComposer from '@/components/InputComposer.vue';
import { useCreationDraftStore } from '@/stores/creationDraft';
import { useRouter } from 'vue-router';
import { useCreationHistoryStore } from '@/stores/creationHistory';
import { createVideoTask,getVideoTask } from '@/shared/api/videoTasks';

type submitData={
  prompt:string
  mode:'agent'|'video'
  image:File|null
  ratio: VideoRatio
}
type userMessage={
  id:string
  content:string
  turnId: string | null
  imageUrl:string
  videoUrl: string
  mode:'agent'|'video'
  status:taskStatus
  ratio: VideoRatio
}
type taskStatus =
  | 'queued'
  | 'running'
  | 'cancelled'
  | 'succeeded'
  | 'failed'
type VideoRatio = '16:9' | '9:16' | '1:1'

const router=useRouter()
const creationDraftStore=useCreationDraftStore()
const creationHistoryStore = useCreationHistoryStore()
const userMessages=ref<userMessage[]>([])
// 当组件挂载后，Vue 会自动把模板中的 <section> 元素赋值给 generationArea.value。
const generationArea=ref<HTMLElement | null>(null)
const mockTimerIds: number[] = []
// 真实后端任务查询使用
const pollingTimerIds:number[]=[]

function clearPollingTimers(){
  pollingTimerIds.forEach((timerId)=>{
    window.clearTimeout(timerId)
  })
  pollingTimerIds.length=0
}
// 状态文字函数
function getStatusText(status:taskStatus){
    if(status==='queued') return '排队中'
    if(status==='running') return '生成中'
    if(status==='succeeded') return '已完成'
    if(status==='failed') return'生成失败'
    return '已取消'
}
// 更新状态函数
function updateTaskStatus(id:string,status:taskStatus){
    const message=userMessages.value.find((item)=>item.id===id)

    if(message&& message.status!=='cancelled'){
      message.status=status
    }
}
// 取消函数
function cancelTask(id: string) {
  const message = userMessages.value.find((item) => item.id === id)

  if (message) {
    message.status = 'cancelled'
  }
}
// 重新生成函数
async function retryTask(id:string){
  const message=userMessages.value.find((item)=>item.id===id)
  if(!message) return
  if(message.status === 'queued' || message.status === 'running'){//任务在进行中，直接退出
    return
  }
  message.status='queued'
  message.videoUrl = ''
  // Agent 目前继续使用页面 Mock
  if (message.mode === 'agent') {
    startMockTask(message.id, false)
    return
  }
  try {
    const task = await createVideoTask({
      prompt: message.content,
      ratio: message.ratio,
    })
    // 使用新任务的 ID 替换旧任务 ID
    message.id = task.taskId
    message.status = task.status
    creationHistoryStore.saveCurrentConversation(
      userMessages.value,
    )
    await pollVideoTask(task.taskId)

  }catch(error) {
    message.status = 'failed'

    creationHistoryStore.saveCurrentConversation(
      userMessages.value,
    )

    console.error('重新生成视频失败', error)
  }
}
// 抽取启动Mock任务函数
function startMockTask(id:string,shouldFail:boolean){
  const runningTimerId = window.setTimeout(() => {
    updateTaskStatus(id, 'running')
  }, 1500)

  const succeededTimerId = window.setTimeout(() => {
    if (shouldFail) {
      updateTaskStatus(id, 'failed')
    } else {
      updateTaskStatus(id, 'succeeded')
    }
  }, 5000)

  mockTimerIds.push(runningTimerId, succeededTimerId)
}


function getRatioClass(ratio: VideoRatio) {
  if (ratio === '9:16') return 'ratio-portrait'
  if (ratio === '1:1') return 'ratio-square'
  return 'ratio-landscape'
}

// 单词查询函数
async function pollVideoTask(id:string) {
  
  let message = userMessages.value.find(
    (item) => item.id === id,
  )
  // 消息不存在或者已经取消，就不要发送请求
  if(!message||message.status==='cancelled'){
    return
  }
  try{
    const task = await getVideoTask(id)
    // 请求期间，用户可能已经取消任务,如果不再次检查，晚到的响应就会把“已取消”重新改成“已完成”。
    message = userMessages.value.find(
      (item) => item.id === id,
    )
    if (!message || message.status === 'cancelled') {
      return
    }
    message.status = task.status
    message.videoUrl = task.videoUrl || ''
    creationHistoryStore.saveCurrentConversation(
      userMessages.value,
    )
     // 只有未结束状态才继续查询
    if (
      task.status === 'queued' ||
      task.status === 'running'
    ) {
      const timerId = window.setTimeout(() => {
        void pollVideoTask(id)
      }, 3000)

      pollingTimerIds.push(timerId)
    }
  }catch(error){
    console.log('查询视频任务失败',error)
  }
  
}

// 提交表单
async function handleSubmit(data:submitData){
  try{
    let id=String(Date.now())
    let status:taskStatus='queued'
    if (data.mode === 'video') {
      const task = await createVideoTask({
        prompt: data.prompt,
        ratio: data.ratio,
      })
      id = task.taskId
      status = task.status
    }
    userMessages.value.push({
      id,
      content: data.prompt,
      mode: data.mode,
      imageUrl: data.image
        ? URL.createObjectURL(data.image)
        : '',
      videoUrl: '',
      status,
      ratio: data.ratio,
      turnId: null,
    })
    creationHistoryStore.saveCurrentConversation(
      userMessages.value,
    )
    // Agent 暂时继续使用页面 Mock
    if (data.mode === 'agent') {
      const shouldFail = data.prompt.includes('失败')
      startMockTask(id, shouldFail)
    }
    if (data.mode === 'video') {
      await pollVideoTask(id)
    }
    await nextTick()
    if (generationArea.value) {
      generationArea.value.scrollTop =
        generationArea.value.scrollHeight
    }
  }catch(error){
    console.error('创建视频任务失败', error)
  }
}

function openEditor(id:string){
  void router.push(`/projects/mock-${id}/editor`)
}

function startNewChat(){
  creationHistoryStore.saveCurrentConversation(userMessages.value)
  // 表示接下来要创建一条新对话
  creationHistoryStore.startNewConversation()
  // 清空页面显示
  userMessages.value = []

  // 停止旧对话的 Mock 定时器
  mockTimerIds.forEach((timerId) => {
    window.clearTimeout(timerId)
  })

  mockTimerIds.length = 0
  clearPollingTimers()
}

async function selectChat(id: string) {
  // 场景：离开当前对话前，先保留当前页面内的数据
  creationHistoryStore.saveCurrentConversation(
    userMessages.value,
  )

  // 场景：切换对话后，旧对话不应继续在后台轮询
  clearPollingTimers()

  try {
    // 从数据库读取被点击对话的完整内容
    const selectedMessages =
      await creationHistoryStore.loadConversation(id)

    userMessages.value = [...selectedMessages]
  } catch (error) {
    console.error('读取历史对话失败', error)
  }
}


onMounted(async()=>{
  // 场景：刷新页面后，从数据库恢复左侧历史标题
  await creationHistoryStore.loadConversations()

  const savedMessages = creationHistoryStore.getCurrentMessages()
  if (savedMessages.length > 0) {
    userMessages.value = [...savedMessages]
  }
  const draft=creationDraftStore.takeDraft()
  if(draft){
    await handleSubmit(draft)
  }
})

onBeforeUnmount(()=>{
  creationHistoryStore.saveCurrentConversation(userMessages.value)

  mockTimerIds.forEach((timerId) => {
    window.clearTimeout(timerId)
  })
  clearPollingTimers()
})

</script>

<style scoped>
.create-page{
  display: flex;
  min-height: 100vh;
  overflow: hidden;
}
.create-content{
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  background: #f7f8fa;
  height: 100vh;
}
.generation-area{
  flex:1;
  min-height: 0;
  overflow-y: auto;/**当内容高度超过容器高度时，自动显示垂直滚动条 */
}
.generation-stream{
  width: 100%;
  max-width: 1010px;
  min-height: 100%;
  margin: 0 auto;
  padding: 32px 0 20px;
}
.inputComposer-area{
  width: 100%;
  max-width: 1010px;
  margin: 0 auto;
  padding-bottom: 20px;
  flex-shrink: 0;/* 用于控制元素在空间不足时是否缩小。*/
}
.user-message-row{
  display: flex;
  justify-content: flex-end;
  margin-bottom: 20px;
}
.user-message-content{
  display: flex;
  flex-direction: column;
  max-width: 70%;
  align-items: flex-end;

}
.user-message-image{
  margin-right: 12px;
  width: 50px;
  height: 50px;
  /* border-radius: 12px;  */
  object-fit: cover;/*保持比例，无空白，可能裁剪，确保用户上传的图片在聊天窗口中显示整齐，不会变形或撑破布局。*/
}
.user-message-text{
  padding: 12px 16px;
  color: #1f2329;
  font-size: 16px;
  line-height: 1.6;
  background: #eef0f3;
  border-radius: 13px;
}
.conversation{
  margin-bottom: 36px;
}
.model-res{
  width: 75%;
}
.model-reply{
  font-size: 16px;
  line-height: 1.7;
  margin: 0;
}
.agent-plan{
  margin-top: 16px;
  padding: 16px 18px;
  background: rgb(255, 255, 255);
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
.agent-plan-title{
  margin-bottom: 12px;
  font-size: 14px;
  font-weight: 600;
}
.agent-plan ol{
  padding-left: 20px;
  margin: 0;
}
.agent-plan li{
  margin-bottom: 8px;
  color: #5f6672;
  font-size: 14px;
}
.generation-result{
  margin-top: 16px;
  overflow: hidden;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
.task-header{
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  font-size: 14px;
}
.task-header > span:first-child{
  font-weight: 600;
}
.task-status{
  color: #078ec8;
}
.video-placeholder{
  display: flex;
  max-width: 100%;
  /* height: 240px; */
  /* aspect-ratio: 16/9;*用于定义元素的宽高比。 */
  align-items: center;
  justify-content: center;
  color: #667085;
  font-size: 14px;
  background-color: #eaf6fc;
  margin: 0 auto;
}
.ratio-landscape {
  width: 100%;
  aspect-ratio: 16 / 9;
}

.ratio-square {
  width: 400px;
  aspect-ratio: 1 / 1;
}

.ratio-portrait {
  width: 225px;
  aspect-ratio: 9 / 16;
}
.task-footer{
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  color: #727d89;
  font-size: 13px;
}
.task-footer button{
  padding: 3px 4px;
  color: #4b5563;
  background: white;
  border: 1px solid #dcdfe5;
  border-radius: 3px;
}
.generated-video{
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.failed-message {
  color: #d92d20;
}
.task-actions{
  display: flex;
  gap: 8px;
}
.task-footer .edit-button{
  color: white;
  background-color: var(--color-primary);
  border-color: var(--color-primary);
}
</style>
