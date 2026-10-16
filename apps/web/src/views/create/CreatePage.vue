<template>
  <div class="create-page">
    <AppSidebar/>
    <CreationHistoryPanel @new-chat="startNewChat" @select-chat="selectChat"></CreationHistoryPanel>
    <main class="create-content">
      <section class="generation-area" ref="generationArea">
        <div class="generation-stream">
          <!-- 每个输入输出区域 -->
          <div v-for="message in userMessages" :key="message.turnId" class="conversation">
            <!-- 用户输入区域 -->
            <div class="user-message-row">
              <div class="user-message-content">
                <img v-if="message.imageUrl" class="user-message-image" :src="message.imageUrl" alt="">
                <div class="user-message-text">{{ message.content }}</div>
              </div>
            </div>
            <!-- 模型回复区域 -->
            <div class="model-res">
              <p class="model-reply">
                {{
                  message.taskId
                    ? `视频任务：${getStatusText(message.status)}`
                    : message.mode === 'agent'
                      ? '创作沟通与建议见下方 Agent 卡片。'
                      : '已保存创作需求，尚未取得视频任务。'
                }}
              </p>

              <!-- 规划与视频结果分别展示；有视频后也保留规划记录。 -->
              <div
                v-if="message.mode === 'agent'"
                class="agent-plan"
              >
                <div class="agent-plan-title">Agent 规划沟通</div>

                <p v-if="message.isReplying" class="agent-note">
                  {{ message.replyDraft ? '正在接收回复并处理本轮请求……' : '正在理解需求并整理方案……' }}
                </p>

                <!-- delta只更新草稿；收到done后用正式结果替换，不重复追加全文。 -->
                <div
                  v-if="message.assistantContent !== null || message.replyDraft"
                  class="agent-reply-content"
                >{{ message.assistantContent ?? message.replyDraft }}</div>

                <!-- 工具终态说明与原创作方案分开；说明失败不影响已生成的视频。 -->
                <p v-if="message.isSummarizingResult" class="agent-note">Agent 正在根据真实任务结果整理说明……</p>
                <div v-if="message.resultSummary" class="agent-reply-content">{{ message.resultSummary }}</div>
                <p v-if="message.resultSummaryError" class="agent-error">{{ message.resultSummaryError }}</p>
                <p v-if="message.resultSummaryState === 'processing' && !message.isSummarizingResult" class="agent-note">
                  结果说明正在后端处理中，稍后重新打开此对话查看。
                </p>
                <!-- 历史读取不自动调用模型；离页后完成的任务可由用户主动请求说明。 -->
                <button
                  v-if="message.canSummarizeResult && message.taskId && isTerminalStatus(message.status) && message.resultSummaryState === 'idle'"
                  type="button"
                  :disabled="isPageBusy"
                  @click="summarizeAgentResult(message)"
                >让 Agent 总结结果</button>

                <!-- 沟通文案和真正的视频描述分开，确认时可以核对执行内容。 -->
                <div
                  v-if="message.generationPrompt && message.generationPrompt !== message.assistantContent"
                  class="agent-reply-content"
                >{{ message.generationPrompt }}</div>

                <!-- 发生错误时，片段和错误提示同时保留。 -->
                <div v-if="message.replyError" class="agent-error">
                  {{ message.replyError }}
                </div>
                <p v-if="message.replyError && message.replyDraft && message.assistantContent === null" class="agent-note">
                  上方为尚未确认完成的回复片段，不代表生成已执行。请重新读取本轮结果。
                </p>

                <p
                  v-if="
                    !message.isReplying &&
                    message.assistantContent === null &&
                    !message.replyDraft &&
                    !message.replyError
                  "
                  class="agent-note"
                >
                  本轮需求已保存，尚未取得 Agent 回复。
                </p>

                <!-- 已保存的回复不重复请求；旧轮次不补发过期回复。 -->
                <button
                  v-if="
                    message.assistantContent === null &&
                    message.turnId === latestAgentTurnId
                  "
                  type="button"
                  :disabled="isPageBusy"
                  @click="requestAgentReply(message.turnId)"
                >
                  {{
                    message.isReplying
                      ? '等待回复中……'
                      : message.replyError
                        ? '重试本轮回复'
                        : '请求本轮回复'
                  }}
                </button>

                <p
                  v-if="message.assistantContent !== null"
                  class="agent-note agent-followup-hint"
                >
                  {{ message.taskId ? '任务已提交，下方显示实际生成状态。'
                    : message.executionState === 'unconfirmed' ? '提交结果待确认，系统不会重复生成。'
                    : message.generationPrompt ? '方案尚未执行，可以继续修改，或确认生成。'
                    : '可以在下方继续沟通；需要生成时请明确说明。' }}
                </p>
                <!-- 有经后端校验的生成提议才显示按钮，普通追问不显示。 -->
                <button
                  v-if="
                    message.generationPrompt &&
                    (message.action === 'prepare_video' || message.action === 'generate_video') &&
                    message.executionState === 'idle' &&
                    message.turnId === latestAgentTurnId &&
                    !message.taskId
                  "
                  type="button"
                  :disabled="isPageBusy || Boolean(message.requestError)"
                  @click="generateFromAgent(message.turnId)"
                >
                  {{
                    message.isCreatingTask
                      ? '正在提交……'
                      : `按此描述生成 · 5秒 · ${message.ratio}`
                  }}
                </button>

                <p v-if="message.requestError" class="agent-error">
                  {{ message.requestError }}
                </p>
              </div>
               <!-- 后续放视频生成任务和生成结果 -->
               <div  v-if="message.taskId && message.status !== null" class="generation-result">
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
                  <span>{{ message.ratio }} · {{message.duration===null?'读取中':`${message.duration}秒`}}</span>
                  <!-- 情况一：任务在执行，显示取消生成按钮 -->
                  <button 
                    v-if="message.status==='queued' &&message.taskId" 
                    type="button"
                    @click="cancelTask(message.turnId)"
                  >
                    取消生成
                  </button>
                  <!-- 情况二：任务生成失败，显示重新生成按钮 -->
                  <button
                    v-if="message.status === 'failed'&& message.mode === 'video'"
                    type="button"
                    @click="retryTask(message.turnId)"
                  >
                    重新生成
                  </button>
                  <!-- 任务完成，显示重新生成和进入编辑器 -->
                  <div
                    v-else-if="message.status === 'succeeded'"
                    class="task-actions"
                  >
                    <button
                      type="button" v-if="message.mode === 'video'"
                      @click="retryTask(message.turnId)"
                    >
                      重新生成
                    </button>
                    <button
                      v-if="message.taskId"
                      class="edit-button"
                      type="button"
                      @click="openEditor(message.taskId)"
                    >
                      进入编辑器
                    </button>
                  </div>
                  <button
                    v-if="message.status==='succeeded'||
                    message.status==='failed'||
                    message.status==='cancelled'"
                    class="delete-button"
                    type="button"
                    @click="handleDeleteTurn(message.turnId)"
                    >
                    删除本轮
                    </button>
                </div>
               </div>
            </div>
          </div>
        </div>
      </section>
      <div class="inputComposer-area">
        <InputComposer :disabled="isPageBusy" @submit="handleSubmit"></InputComposer>
      </div>

    </main>
  </div>
  
</template>

<script setup lang="ts">
import { ref,onBeforeUnmount,nextTick,onMounted ,computed} from 'vue';
import AppSidebar from '@/components/AppSidebar.vue';
import CreationHistoryPanel from '@/components/CreationHistoryPanel.vue';
import InputComposer from '@/components/InputComposer.vue';
import { useCreationDraftStore } from '@/stores/creationDraft';
import { useRouter } from 'vue-router';
import { useCreationHistoryStore } from '@/stores/creationHistory';
import { createVideoTask,getVideoTask,cancelVideoTask } from '@/shared/api/videoTasks';
import {
  createConversation,
  addConversationTurn,
  deleteConversationTurn,
  requestConversationReply,
  confirmAgentGeneration,
  requestAgentResult,
  type ConversationReply,
  type AgentAction,
  type AgentExecutionState,
  type AgentResultState,
} from '@/shared/api/conversations'


type submitData={
  prompt:string
  mode:'agent'|'video'
  image:File|null
  ratio: VideoRatio
}
type userMessage={
  turnId: string
  taskId: string | null
  content:string
  imageUrl:string
  videoUrl: string
  mode:'agent'|'video'
  // null：当前还没有视频任务
  // 不给方舟的任务状态增加“等待确认”等内容
  status: taskStatus | null
  ratio: VideoRatio
  duration: number | null
  agentDraft: AgentDraft | null

  // 创建请求是否正在进行，不等于视频正在生成
  isCreatingTask: boolean

  // 请求失败与方舟任务失败分开
  requestError: string
  // 真正用于展示的模型回复。
  assistantContent: string | null
  // 有值表示模型提出了有效的生成提议，不代表已经确认或执行。
  generationPrompt: string | null
  action: AgentAction | null
  executionState: AgentExecutionState
  resultSummary: string | null
  resultSummaryError: string
  resultSummaryState: AgentResultState
  canSummarizeResult: boolean
  isSummarizingResult: boolean

  // 正在接收的文字，尚未得到保存完成确认。
  replyDraft: string
  // 当前浏览器是否正在等待这轮回复。
  isReplying: boolean

  // 文字回复请求失败，不等于视频生成失败。
  replyError: string
}
type taskStatus =
  | 'queued'
  | 'running'
  | 'cancelled'
  | 'succeeded'
  | 'failed'
type VideoRatio = '16:9' | '9:16' | '1:1'
// 保存用户正在修改的草稿。
type AgentDraft={
  prompt:string
  ratio:VideoRatio
}

const router=useRouter()
const creationDraftStore=useCreationDraftStore()
const creationHistoryStore = useCreationHistoryStore()
const userMessages=ref<userMessage[]>([])
// 保存当前浏览器读取连接的控制器，离开页面时释放。
let replyController: AbortController | null = null
const isSubmitting = ref(false)
const isLoadingHistory = ref(true)

// 当前这一步先串行处理提交、回复和历史读取，
// 防止上一轮还没回复，就把下一轮提交给模型。
const isPageBusy = computed(() => {
  return (
    isSubmitting.value ||
    isLoadingHistory.value ||
    userMessages.value.some(
      (message) => message.isReplying || message.isCreatingTask || message.isSummarizingResult,
    ) 
  )
})

// 后端只允许对最新的未回复 Agent 轮次请求回复。
// 前端按钮也遵守同样的规则。
const latestAgentTurnId = computed(() => {
  const agentMessages = userMessages.value.filter(
    (message) => message.mode === 'agent',
  )

  return agentMessages[agentMessages.length - 1]?.turnId ?? null
})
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

// 回到历史对话时只恢复已有任务的查询，不重发模型请求或创建视频。
function resumeVisibleVideoTasks() {
  for (const message of userMessages.value) {
    if (message.taskId && (message.status === 'queued' || message.status === 'running')) {
      void pollVideoTask(message.taskId)
    }
  }
}
// 状态文字函数
function getStatusText(status:taskStatus|null){
    if (status === null) return '尚未创建视频任务'
    if(status==='queued') return '排队中'
    if(status==='running') return '生成中'
    if(status==='succeeded') return '已完成'
    if(status==='failed') return'生成失败'
    return '已取消'
}
// 更新状态函数
function updateTaskStatus(turnId:string,status:taskStatus){
    const message=userMessages.value.find((item)=>item.turnId===turnId)

    if(message&& message.status!=='cancelled'){
      message.status=status
    }
}
// 取消函数
async function cancelTask(turnId: string) {
  const message = userMessages.value.find((item) => item.turnId === turnId)

  if (
    !message ||
    !message.taskId ||
    message.status !== 'queued'
  ) {
    return
  }
   try {
    const cancelledTask = await cancelVideoTask(
      message.taskId,
    )

    // 后端和数据库确认取消成功后，再更新页面
    message.status = cancelledTask.status
  } catch (error) {
    console.error('取消视频任务失败', error)

    window.alert(
      error instanceof Error
        ? error.message
        : '取消视频任务失败',
    )
  }

}
// 重新生成函数
async function retryTask(turnId:string){
  const message=userMessages.value.find((item)=>item.turnId===turnId)
  if(!message) return
  if(message.status === 'queued' || message.status === 'running'){//任务在进行中，直接退出
    return
  }
  message.status='queued'
  message.videoUrl = ''
  // Agent 目前继续使用页面 Mock
  if (message.mode === 'agent') {
    startMockTask(message.turnId, false)
    return
  }
  try {
    const task = await createVideoTask({
      prompt: message.content,
      ratio: message.ratio,
      turnId: message.turnId,
    })
    // 使用新任务的 ID 替换旧任务 ID
    message.taskId = task.taskId
    message.status = task.status
    await pollVideoTask(task.taskId)

  }catch(error) {
    message.status = 'failed'
    console.error('重新生成视频失败', error)
  }
}


// 抽取启动Mock任务函数
function startMockTask(turnId:string,shouldFail:boolean){
  const runningTimerId = window.setTimeout(() => {
    updateTaskStatus(turnId, 'running')
  }, 1500)

  const succeededTimerId = window.setTimeout(() => {
    if (shouldFail) {
      updateTaskStatus(turnId, 'failed')
    } else {
      updateTaskStatus(turnId, 'succeeded')
    }
  }, 5000)

  mockTimerIds.push(runningTimerId, succeededTimerId)
}


function getRatioClass(ratio: VideoRatio) {
  if (ratio === '9:16') return 'ratio-portrait'
  if (ratio === '1:1') return 'ratio-square'
  return 'ratio-landscape'
}

// 单次查询函数
async function pollVideoTask(taskId:string, summarizeWhenDone = false) {
  //message 不是副本，而是 直接指向 userMessages 数组里的那个对象。
  let message = userMessages.value.find(
    (item) => item.taskId === taskId,
  )
  // 消息不存在或者已经取消，就不要发送请求
  if(!message||message.status==='cancelled'){
    return
  }
  try{
    const task = await getVideoTask(taskId)
    // 请求期间，用户可能已经取消任务,如果不再次检查，晚到的响应就会把“已取消”重新改成“已完成”。
    message = userMessages.value.find(
      (item) => item.taskId === taskId,
    )
    if (!message || message.status === 'cancelled') {
      return
    }
    message.status = task.status
    if(task.assetId){
        message.videoUrl =`/api/assets/${encodeURIComponent(task.assetId)}/file`
    }else{
        message.videoUrl = task.videoUrl || ''
    }
  
    message.duration = task.duration || null//修改 message.duration 会触发响应式更新
     // 只有未结束状态才继续查询
    if (
      task.status === 'queued' ||
      task.status === 'running'
    ) {
      const timerId = window.setTimeout(() => {
        void pollVideoTask(taskId, summarizeWhenDone)
      }, 3000)

      pollingTimerIds.push(timerId)
    } else if (summarizeWhenDone && message.mode === 'agent' && message.canSummarizeResult) {
      // 只有本次主动生成的任务链自动总结。恢复历史只查状态，不隐式调用模型。
      await summarizeAgentResult(message)
    }
  }catch(error){
    console.log('查询视频任务失败',error)
  }
  
}

function isTerminalStatus(status: taskStatus | null) {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

async function summarizeAgentResult(message: userMessage) {
  const conversationId = creationHistoryStore.activeConversationId
  const taskId = message.taskId
  if (!conversationId || !taskId || !message.canSummarizeResult ||
      !isTerminalStatus(message.status) || message.resultSummaryState !== 'idle' || message.isSummarizingResult) return
  message.isSummarizingResult = true
  message.resultSummaryState = 'processing'
  try {
    const reply = await requestAgentResult(conversationId, message.turnId)
    // 等待期间可能切换对话：晚到的说明不能写进另一个对话。
    if (creationHistoryStore.activeConversationId !== conversationId ||
        !userMessages.value.includes(message) || reply.task?.taskId !== taskId) return
    message.resultSummary = reply.resultSummary ?? null
    message.resultSummaryError = reply.resultSummaryError ?? ''
    message.resultSummaryState = reply.resultSummaryState ?? 'idle'
  } catch {
    // 文本说明异常与视频失败分开；不清空视频，不自动重试生成或文字请求。
    message.resultSummaryState = 'failed'
    message.resultSummaryError = '结果说明暂不可用，视频结果已保留；请稍后重新打开历史查看。'
  } finally {
    message.isSummarizingResult = false
  }
}

async function requestAgentReply(turnId: string) {
  const conversationId = creationHistoryStore.activeConversationId
  const message = userMessages.value.find(
    (item) => item.turnId === turnId,
  )

  if (
    !conversationId ||
    !message ||
    message.mode !== 'agent' ||
    message.isReplying ||
    replyController !== null ||
    message.assistantContent !== null ||
    turnId !== latestAgentTurnId.value
  ) {
    return
  }

  const controller = new AbortController()
  replyController = controller

  message.isReplying = true
  message.replyError = ''
  message.replyDraft = ''

  try {
    await nextTick()

    if (generationArea.value) {
      generationArea.value.scrollTop =
        generationArea.value.scrollHeight
    }

    const reply = await requestConversationReply(
      conversationId,
      turnId,
      {
        signal: controller.signal,

        // API 每解析出一个 delta，就调用这个函数。
        onDelta(text) {
          if (controller.signal.aborted) return

          // message 来自响应式数组，追加文字会更新页面。
          message.replyDraft += text
        },
      },
    )

    if (controller.signal.aborted) return

    // 只有收到 done，await 才取得最终结果。
    await applyAgentReply(message, reply)
  } catch (error) {
    // 主动离开页面不显示“生成失败”。
    if (controller.signal.aborted) return

    // 保留已经收到的片段，方便查看。
    // assistantContent 仍为 null，不开放生成按钮。
    message.replyError =
      error instanceof Error
        ? error.message
        : '读取回复失败'
  } finally {
    message.isReplying = false

    if (replyController === controller) {
      replyController = null
    }
  }
}

// 即时回复、主动确认共用结果映射；这里仅展示/查询任务，不创建付费任务。
async function applyAgentReply(message: userMessage, reply: ConversationReply) {
  message.assistantContent = reply.assistantContent
  message.generationPrompt = reply.generationPrompt
  message.action = reply.action
  message.executionState = reply.executionState
  message.resultSummary = reply.resultSummary ?? null
  message.resultSummaryError = reply.resultSummaryError ?? ''
  message.resultSummaryState = reply.resultSummaryState ?? 'idle'
  message.canSummarizeResult = reply.canSummarizeResult ?? false
  message.replyDraft = ''
  message.requestError = reply.executionError || (reply.executionState === 'unconfirmed'
    ? '生成提交结果待确认，系统不会自动重试。请先检查历史任务。' : '')
  if (reply.task) {
    message.taskId = reply.task.taskId
    message.status = reply.task.status
    await pollVideoTask(reply.task.taskId, true)
  }
}

// 增加连接现有接口的函数
async function generateFromAgent(turnId: string) {
  if (isPageBusy.value) return

  // 从页面数组中找到这轮消息，修改它会更新界面。
  const message = userMessages.value.find(
    (item) => item.turnId === turnId,
  )

  if (
    !message ||
    message.mode !== 'agent' ||
    message.turnId !== latestAgentTurnId.value ||
    message.taskId ||
    message.isCreatingTask ||
    message.requestError
  ) {
    return
  }

  const conversationId = creationHistoryStore.activeConversationId
  if (!conversationId || !message.generationPrompt || message.executionState !== 'idle' ||
      (message.action !== 'prepare_video' && message.action !== 'generate_video')) return

  message.isCreatingTask = true
  message.requestError = ''

  try {
    // 方案确认走后端统一授权/去重入口，不能直接调用通用视频创建接口。
    const reply = await confirmAgentGeneration(conversationId, message.turnId)
    await applyAgentReply(message, reply)
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : '提交失败'

    // 请求失败不代表方舟任务一定失败。
    // 特别是网络中断时，不自动再次创建，避免重复扣费。
    message.requestError =
      `${reason}。请先刷新并检查历史任务，确认结果后再处理。`
  } finally {
    message.isCreatingTask = false
  }
}

// 提交表单
async function handleSubmit(data: submitData) {
  if (isPageBusy.value) return
  isSubmitting.value = true

  let newMessage: userMessage | null = null

  try {
    let turnId = ''

    const conversationInput = {
      prompt: data.prompt,
      mode: data.mode,
      ratio: data.ratio,
      generationConsent: data.mode === 'agent' ? 'single_video_5s' as const : undefined,
    }

    if (creationHistoryStore.activeConversationId) {
      // 场景：当前已经打开了一条对话
      // 只需要在该对话中增加一个新轮次
      const newTurn = await addConversationTurn(
        creationHistoryStore.activeConversationId,
        conversationInput,
      )

      turnId = newTurn.id

      // 这次提交会更新对话时间，
      // 重新读取列表后，最近使用的对话会排在前面。
      await creationHistoryStore.loadConversations()
    } else {
      // 场景：用户点击“新对话”后第一次提交
      // 后端需要同时创建对话和第一个轮次
      const newConversation = await createConversation(
        conversationInput,
      )

      const firstTurn = newConversation.turns[0]

      if (!firstTurn) {
        throw new Error('后端没有返回新建的对话轮次')
      }

      turnId = firstTurn.id

      // 重新读取左侧历史列表，让新对话马上显示出来
      await creationHistoryStore.loadConversations()

      // 将刚创建的数据库对话设置为当前对话
      creationHistoryStore.activeConversationId =
        newConversation.id
    }

    // 先把本轮用户消息显示到页面中
    newMessage = {
      turnId,
      taskId: null,
      content: data.prompt,
      mode: data.mode,
      imageUrl: data.image
        ? URL.createObjectURL(data.image)
        : '',
      videoUrl: '',
      status: null,
      ratio: data.ratio,
      duration:null,
      agentDraft:
      data.mode === 'agent'
        ? {
            prompt: data.prompt,
            ratio: data.ratio,
          }
        : null,

      isCreatingTask: false,
      requestError: '',
      assistantContent: null,
      generationPrompt: null,
      action: null,
      executionState: 'idle',
      resultSummary: null,
      resultSummaryError: '',
      resultSummaryState: 'idle',
      canSummarizeResult: false,
      isSummarizingResult: false,
      isReplying: false,
      replyError: '',
      replyDraft: '',
    }

    userMessages.value.push(newMessage)

    if (data.mode === 'video') {
      // 创建视频任务时，把刚取得的 turnId 传给后端，作用是验证 turnId 是否存在于数据库中。
      const task = await createVideoTask({
        prompt: data.prompt,
        ratio: data.ratio,
        turnId,
      })

      newMessage.taskId = task.taskId
      newMessage.status = task.status

      await pollVideoTask(task.taskId)
    }

    if (data.mode === 'agent') {
      await requestAgentReply(turnId)
    }

    await nextTick()

    if (generationArea.value) {
      generationArea.value.scrollTop =
        generationArea.value.scrollHeight
    }
  } catch (error) {
     console.error('提交创作内容失败', error)

    window.alert(
      error instanceof Error
        ? error.message
        : '提交创作内容失败',
    )
  }finally {
    isSubmitting.value = false
  }
}

function openEditor(taskId:string){
   void router.push({
    name: 'video-editor',
    params: {
      taskId,
    },
  })
}

// 删除对话
async function handleDeleteTurn(turnId:string){
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }
  const conversationId=creationHistoryStore.activeConversationId
  if(!conversationId) return
  const confirmed=window.confirm('确定删除这条创作内容吗？删除后无法恢复。')
  if (!confirmed) {
    return
  }
  try{
    await deleteConversationTurn(conversationId,turnId)
    // 删除成功后重新查询数据库
    userMessages.value=await creationHistoryStore.loadConversation(conversationId)
  }catch(error){
    console.error('删除创作内容失败', error)
    window.alert(
      error instanceof Error
        ? error.message
        : '删除创作内容失败',
    )
  }
}

function startNewChat(){
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }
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
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }

  isLoadingHistory.value = true
  clearPollingTimers()

  try {
    userMessages.value =
      await creationHistoryStore.loadConversation(id)
    resumeVisibleVideoTasks()
  } catch (error) {
    window.alert(
      error instanceof Error
        ? error.message
        : '读取历史对话失败',
    )
  } finally {
    isLoadingHistory.value = false
  }
}


onMounted(async () => {
  try {
    await creationHistoryStore.loadConversations()

    const conversationId =
      creationHistoryStore.activeConversationId

    if (conversationId) {
      userMessages.value =
        await creationHistoryStore.loadConversation(conversationId)
      resumeVisibleVideoTasks()
    }
  } catch (error) {
    window.alert(
      error instanceof Error
        ? error.message
        : '恢复历史记录失败',
    )

    return
  } finally {
    isLoadingHistory.value = false
  }

  // 历史读取完成后，再处理从首页带过来的输入。
  const draft = creationDraftStore.takeDraft()

  if (draft) {
    await handleSubmit(draft)
  }
})

onBeforeUnmount(()=>{
    // 释放浏览器接收连接，后端仍继续生成和保存。
  replyController?.abort()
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
.delete-button {
  color: #e5484d;
}
.agent-note {
  margin: 0 0 12px;
  color: #727d89;
  font-size: 13px;
}

.agent-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
  font-size: 14px;
}

.agent-field textarea,
.agent-field select {
  padding: 8px 10px;
  border: 1px solid #dcdfe5;
  border-radius: 6px;
  font: inherit;
}

.agent-field textarea {
  resize: vertical;
}
.agent-reply-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.8;
  color: #1f2329;
}

.agent-error {
  margin-bottom: 12px;
  color: #d92d20;
  white-space: pre-wrap;
}

.agent-followup-hint {
  margin-top: 12px;
  margin-bottom: 0;
}
</style>
