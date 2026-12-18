<template>
  <div class="create-page">
    <AppSidebar />
    <CreationHistoryPanel
      :deleting-id="deletingId"
      @delete-chat="removeConversation"
      @new-chat="startNewChat"
      @select-chat="selectConversation"
    ></CreationHistoryPanel>
    <main class="create-content">
      <header class="create-header">
        <div>
          <h1>视频创作</h1>
          <span>从灵感到画面，和 AI 一起完成</span>
        </div>
        <span class="workspace-label">创作工作台</span>
      </header>
      <section class="generation-area" ref="generationArea">
        <div class="generation-stream">
          <div v-if="userMessages.length === 0" class="creation-empty">
            <span class="empty-spark">✦</span>
            <h2>
              {{
                isLoadingHistory ? "正在读取创作记录" : "今天，想创作什么画面？"
              }}
            </h2>
            <p>描述你的想法，直接生成视频，或先和 Agent 一起打磨方案。</p>
          </div>
          <ConversationList ref="conversationList" :key="creationHistoryStore.activeConversationId ?? 'new'"
            :items="userMessages" v-slot="{ message }">
          <div
            :key="message.turnId"
            :id="'turn-' + message.turnId"
            class="conversation"
            :class="{ 'is-target-turn': message.turnId === route.query.turnId }"
          >
            <!-- 用户输入区域 -->
            <div class="user-message-row">
              <div class="user-message-content">
                <img
                  v-if="message.imageUrl"
                  class="user-message-image"
                  :src="message.imageUrl"
                  alt=""
                />
                <div class="user-message-text">{{ message.content }}</div>
                <details v-if="message.videoReference" class="saved-video-reference">
                  <summary>引用的视频生成方案 · 新结果不会覆盖原视频</summary>
                  <p>{{ message.videoReference.prompt }}</p>
                </details>
              </div>
            </div>
            <!-- 模型回复区域 -->
            <div class="model-res">
              <div class="assistant-heading">
                <span class="assistant-avatar">✦</span>
                <span class="assistant-name">创作助手</span>
                <p class="model-reply">
                  {{
                    message.taskId
                      ? `视频任务：${getStatusText(message.status)}`
                      : message.mode === "agent"
                        ? "Agent"
                        : "已保存创作需求，尚未取得视频任务。"
                  }}
                </p>
              </div>

              <AutonomousRunCard v-if="message.run" :run="message.run" :image="message.referenceImage" :prompt="message.generationPrompt" :error="message.runError" :busy="message.runActionPending" :can-modify="!isPageBusy && !isConversationExecuting"
                :result-summary="message.resultSummary" :result-summary-state="message.resultSummaryState" :result-summary-error="message.resultSummaryError"
                :result-review="message.resultReview"
                :image-observation="message.imageObservation"
                :draft="message.runTextDraft" :stream-error="message.runStreamError" :image-prompt="message.imagePrompt"
                @stop="refreshAutonomousRun(message, 'stop')" @refresh="refreshAutonomousRun(message)"
                @confirm-image="refreshAutonomousRun(message, { confirmImageAssetId: $event })" @modify-image="reviseAutonomousImage(message)" @reply-image="replyToReferenceImage(message)" />
              <CreationProgressCard v-else-if="message.mode === 'agent' && !message.isImageReply" :message="message" />
              <!-- 规划与视频结果分别展示；有视频后也保留规划记录。 -->
              <div v-if="message.mode === 'agent' && !message.run" class="agent-plan" :class="{ 'image-reply': message.isImageReply }">
                <div class="agent-plan-title">{{ message.isImageReply ? '参考图回复' : 'Agent 规划沟通' }}</div>
                <ImageObservation v-if="message.imageObservation" :observation="message.imageObservation" />

                <p v-if="message.isReplying" class="agent-note">
                  {{
                    message.isImageReply
                      ? "正在处理参考图回复……"
                      : message.replyDraft
                      ? "正在接收方案草稿，完成校验后才开放操作……"
                      : "正在理解需求并整理方案……"
                  }}
                </p>

                <!-- delta只更新草稿；收到done后用正式结果替换，不重复追加全文。 -->
                <MarkdownText
                  v-if="message.assistantContent !== null || message.replyDraft"
                  class="agent-reply-content"
                  :class="{ 'is-streaming': message.isReplying }"
                  :content="message.assistantContent ?? message.replyDraft"
                />

                <!-- 工具终态说明与原创作方案分开；说明失败不影响已生成的视频。 -->
                <p v-if="message.isSummarizingResult" class="agent-note">
                  Agent 正在交付结果，必要时核对本次视频画面……
                </p>
                <MarkdownText v-if="message.resultSummary && (!message.resultReview || message.resultReview.state === 'completed')" class="agent-reply-content" :content="message.resultSummary" />
                <VideoResultReview v-if="message.resultReview" :review="message.resultReview" />
                <p v-if="message.resultSummaryError" class="agent-error">
                  {{ message.resultSummaryError }}
                </p>
                <p
                  v-if="
                    message.resultSummaryState === 'processing' &&
                    !message.isSummarizingResult
                  "
                  class="agent-note"
                >
                  结果说明正在后端处理中，稍后重新打开此对话查看。
                </p>
                <!-- 历史读取不自动调用模型；离页后完成的任务可由用户主动请求说明。 -->
                <button
                  v-if="
                    message.canSummarizeResult &&
                    message.taskId &&
                    isTerminalStatus(message.status) &&
                    message.resultSummaryState === 'idle'
                  "
                  type="button"
                  :disabled="isPageBusy"
                  @click="summarizeAgentResult(message)"
                >
                  让 Agent 交付结果（按需核对画面）
                </button>

                <!-- 沟通文案和真正的视频描述分开，确认时可以核对执行内容。 -->
                <div
                  v-if="
                    message.generationPrompt &&
                    message.generationPrompt !== message.assistantContent
                  "
                  class="agent-reply-content"
                >
                  {{ message.generationPrompt }}
                </div>

                <!-- 发生错误时，片段和错误提示同时保留。 -->
                <div v-if="message.replyError" class="agent-error">
                  {{ message.replyError }}
                </div>
                <p
                  v-if="
                    message.replyError &&
                    message.replyDraft &&
                    message.assistantContent === null
                  "
                  class="agent-note"
                >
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
                      ? "等待回复中……"
                      : message.replyError
                        ? "重试本轮回复"
                        : "请求本轮回复"
                  }}
                </button>

                <p
                  v-if="message.assistantContent !== null && !message.isImageReply"
                  class="agent-note agent-followup-hint"
                >
                  {{
                    message.taskId
                      ? "任务已提交，下方显示实际生成状态。"
                      : message.executionState === "unconfirmed"
                        ? "提交结果待确认，系统不会重复生成。"
                        : message.generationPrompt
                          ? "方案尚未执行；确认仅执行本条消息的图片与方案，修改请在下方发送。"
                          : "可以在下方继续沟通；需要生成时请明确说明。"
                  }}
                </p>
                <ReferenceImageCard
                  v-if="message.action === 'prepare_image' && message.imagePrompt"
                  :image-prompt="message.imagePrompt"
                  :source-image-url="message.firstFrameAssetId ? getAssetFileUrl(message.firstFrameAssetId) : ''"
                  :image="message.referenceImage ?? null"
                  :selected="Boolean(message.referenceImage?.assetId && firstFrameAssetId === message.referenceImage.assetId)"
                  :busy="isPageBusy"
                  :can-generate="message.turnId === latestAgentTurnId && message.executionState === 'idle'"
                  :can-generate-video="message.turnId === latestAgentTurnId && message.referenceImage?.status === 'succeeded' && message.executionState === 'idle' && !message.taskId"
                  :error="message.imageRequestError"
                  @generate="handleReferenceImage(message, 'POST')"
                  @read="handleReferenceImage(message, 'GET')"
                  @video="generateFromAgent(message.turnId)"
                  @modify="modifyImagePlan(message)"
                  @select-image="selectReferenceImage(message)"
                />
                <!-- 有经后端校验的生成提议才显示按钮，普通追问不显示。 -->
                <button
                  v-if="
                    message.generationPrompt &&
                    (message.action === 'prepare_video' ||
                      message.action === 'generate_video') &&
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
                      ? "正在提交……"
                      : `按此描述生成 · 4秒 · ${message.ratio}`
                  }}
                </button>

                <p v-if="message.requestError" class="agent-error">
                  {{ message.requestError }}
                </p>
              </div>
              <!-- 后续放视频生成任务和生成结果 -->
              <!-- 提交请求与生成任务是两种状态；没拿到taskId也必须留下反馈。 -->
              <div v-if="message.mode === 'video' && (message.isCreatingTask || message.requestError || !message.taskId)" class="direct-submission">
                <strong>{{ message.isCreatingTask ? '正在提交视频请求……' : '视频提交结果待确认' }}</strong>
                <p v-if="!message.isCreatingTask">{{ message.requestError || '本轮尚未查到视频任务，不能确认上次是否提交成功。' }}</p>
                <p v-if="!message.isCreatingTask">不会自动重新生成。请先查询本轮任务；暂未查到记录也不代表远端一定没有创建。</p>
                <button v-if="!message.isCreatingTask" type="button" :disabled="isPageBusy" @click="checkDirectSubmission(message)">
                  {{ message.isCheckingSubmission ? '正在查询……' : '查询本轮任务' }}
                </button>
              </div>
              <div
                v-if="message.taskId && message.status !== null"
                class="generation-result"
              >
                <p
                  v-if="videoTasks.tasks[message.taskId]?.queryError"
                  class="agent-error"
                >
                  任务进度提示：{{ videoTasks.tasks[message.taskId]!.queryError
                  }}。
                  <button
                    type="button"
                    @click="videoTasks.refresh(message.taskId)"
                  >
                    重新查询
                  </button>
                </p>
                <div class="task-header">
                  <span>{{
                    message.status === "succeeded" ? "生成结果" : "视频生成"
                  }}</span>
                  <span class="task-status" :class="'is-' + message.status">{{
                    getStatusText(message.status)
                  }}</span>
                </div>
                <div
                  class="video-placeholder"
                  :class="getRatioClass(message.ratio)"
                >
                  <span v-if="message.status === 'queued'"
                    >任务排队中，请稍候...</span
                  >
                  <span v-else-if="message.status === 'running'"
                    >视频正在生成，请稍候...</span
                  >
                  <video
                    v-else-if="
                      message.status === 'succeeded' && message.videoUrl
                    "
                    :src="message.videoUrl"
                    class="generated-video"
                    controls
                  ></video>
                  <span v-else-if="message.status === 'succeeded'"
                    >视频已生成，暂未取得视频地址，请检查任务查询状态。</span
                  >
                  <span
                    v-else-if="message.status === 'failed'"
                    class="failed-message"
                  >
                    视频生成失败，请稍后重试
                  </span>
                  <span v-else>已取消生成</span>
                </div>
                <div class="task-footer">
                  <span
                    >{{ message.ratio }} ·
                    {{
                      message.duration === null
                        ? "读取中"
                        : `${message.duration}秒`
                    }}</span
                  >
                  <!-- 情况一：任务在执行，显示取消生成按钮 -->
                  <button
                    v-if="message.status === 'queued' && message.taskId"
                    type="button"
                    @click="cancelTask(message.turnId)"
                  >
                    取消生成
                  </button>
                  <!-- 情况二：任务生成失败，显示重新生成按钮 -->
                  <button
                    v-if="
                      message.status === 'failed' && message.mode === 'video'
                    "
                    type="button"
                    :disabled="isPageBusy || isConversationExecuting || Boolean(message.requestError)"
                    @click="retryTask(message.turnId)"
                  >
                    重新生成
                  </button>
                  <!-- 任务完成，显示重新生成和进入编辑器 -->
                  <div
                    v-else-if="message.status === 'succeeded'"
                    class="task-actions"
                  >
                    <button type="button" class="continue-video-button" :disabled="isPageBusy" @click="continueFromVideo(message)">基于此方案继续</button>
                    <button
                      type="button"
                      v-if="message.mode === 'video'"
                      :disabled="isPageBusy || isConversationExecuting || Boolean(message.requestError)"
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
                    v-if="
                      message.status === 'succeeded' ||
                      message.status === 'failed' ||
                      message.status === 'cancelled'
                    "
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
          </ConversationList>
        </div>
      </section>
      <div class="inputComposer-area">
        <InputComposer
          ref="composer"
          compact
          :disabled="isPageBusy"
          :submit-blocked="isConversationExecuting"
          :first-frame-url="firstFrameAssetId ? getAssetFileUrl(firstFrameAssetId) : ''"
          :first-frame-source="firstFrameSource"
          :video-reference-label="videoReferenceDraft?.label"
          :image-revision-label="imageRevisionDraft?.label"
          :image-reply-options="imageReplyOptions"
          @remove-first-frame="firstFrameOverride = null; imageRevisionDraft = null"
          @remove-video-reference="videoReferenceDraft = null"
          @remove-image-revision="imageRevisionDraft = null"
          @dismiss-image-reply="imageReplyDismissed = true"
          @submit="handleSubmit"
        ></InputComposer>
        <p class="composer-shortcut">{{ isConversationExecuting ? '当前创作进行中，完成后可继续发送；也可以切换到其它对话。' : 'Enter 发送 · Shift + Enter 换行' }}</p>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { reactive,ref,onBeforeUnmount,nextTick,onMounted,computed,watch} from 'vue';
import AppSidebar from '@/components/AppSidebar.vue';
import CreationHistoryPanel from '@/components/CreationHistoryPanel.vue';
import InputComposer from '@/components/InputComposer.vue';
import ReferenceImageCard from '@/components/ReferenceImageCard.vue';
import CreationProgressCard from '@/components/CreationProgressCard.vue';
import AutonomousRunCard from '@/components/AutonomousRunCard.vue';
import VideoResultReview from '@/components/VideoResultReview.vue';
import ImageObservation from '@/components/ImageObservation.vue';
import MarkdownText from '@/components/MarkdownText.vue';
import { createFrameTextBuffer } from './frameTextBuffer'
import ConversationList from './ConversationList.vue'
import { requestCreationRun, observeCreationRunText, type CreationRun, type CreationRunAction, type RunTextDraft } from '@/shared/api/creationRuns';
import { uploadCreationImage, getAssetFileUrl } from '@/shared/api/assets';
import { useCreationDraftStore, type CreationDraft } from '@/stores/creationDraft';
import { useRouter, useRoute, onBeforeRouteUpdate } from 'vue-router';
import { useCreationHistoryStore, type ConversationMessage } from '@/stores/creationHistory';
import { createVideoTask, cancelVideoTask, type VideoTaskStatus, type VideoRatio } from '@/shared/api/videoTasks';
import { useVideoTasksStore, isActiveVideoTask } from '@/stores/videoTasks';
import {
  createConversation,
  getConversationDetail,
  addConversationTurn,
  deleteConversationTurn,
  deleteConversation,
  requestConversationReply,
  confirmAgentGeneration,
  requestAgentResult,
  requestReferenceImage,
  type VideoReference,
  type ConversationReply,
} from '@/shared/api/conversations'


// 历史读取和当前页面使用同一份消息结构；这里只补页面临时状态。
type userMessage = ConversationMessage & {
  settings?: CreationDraft['settings']
  runError?: string
  runActionPending?: boolean
  runTextDraft?: RunTextDraft | null
  runStreamError?: string
  imageRequestError?: string
  isCheckingSubmission?: boolean
}

const router=useRouter()
const route=useRoute()
const videoTasks=useVideoTasksStore()
const creationDraftStore=useCreationDraftStore()
const creationHistoryStore = useCreationHistoryStore()
const userMessages=ref<userMessage[]>([])
const composer = ref<InstanceType<typeof InputComposer> | null>(null)
// undefined 沿用当前对话最后一轮的图；null 是用户明确移除。不是全局“最近一张图”。
const firstFrameOverride = ref<string | null>()
// 未发送的来源选择仅属于当前输入；原方案快照在提交时由后端读取并保存。
const videoReferenceDraft = ref<{ taskId: string; label: string } | null>(null)
// 只表示尚未发送的修改来源；真正保存和停止旧流程由后端一次完成。
const imageRevisionDraft = ref<{ turnId: string; label: string } | null>(null)
const imageReplyDismissed = ref(false)
const imageReplyOptions = computed(() => imageReplyDismissed.value || imageRevisionDraft.value || videoReferenceDraft.value ? []
  : userMessages.value.flatMap((message, index) => message.run?.status === 'awaiting_image_approval' &&
      !message.run.stopRequested && message.referenceImage?.status === 'succeeded'
    ? [{ turnId: message.turnId, label: `第 ${index + 1} 轮 · ${message.content.slice(0, 28)}` }] : []))
const firstFrameAssetId = computed(() => {
  if (firstFrameOverride.value !== undefined) return firstFrameOverride.value
  const latest = userMessages.value[userMessages.value.length - 1]
  return latest?.referenceImage?.status === 'succeeded' ? latest.referenceImage.assetId : latest?.firstFrameAssetId ?? null
})
// 来源由唯一图片引用派生。新轮次沿用旧图后，仍能定位最初生成它的卡片。
const firstFrameSource = computed(() => {
  if (!firstFrameAssetId.value) return ''
  const index = userMessages.value.findIndex(message =>
    message.referenceImage?.status === 'succeeded' && message.referenceImage.assetId === firstFrameAssetId.value)
  return index < 0 ? '' : `第 ${index + 1} 轮参考图 · ${userMessages.value[index]!.content.slice(0, 28)}`
})
watch(() => creationHistoryStore.activeConversationId, () => { firstFrameOverride.value = undefined; videoReferenceDraft.value = null; imageRevisionDraft.value = null; imageReplyDismissed.value = false })
// 保存当前浏览器读取连接的控制器，离开页面时释放。
let replyController: AbortController | null = null
let referenceController: AbortController | null = null
const isRequestingImage = ref(false)
let pageActive = true // 历史读取可能晚于离页；只控制页面归属，不控制后台视频任务。
const isSubmitting = ref(false)
const deletingId = ref<string | null>(null)
const isLoadingHistory = ref(true)
// 同一对话串行执行，当前页面只需要观察一轮。
const runningMessage = computed(() => userMessages.value.find(message => {
  const run = message.run
  if (!run) return false
  const executing = ['queued', 'running', 'waiting_video'].includes(run.status)
  const summarizing = message.resultSummaryState === 'processing'
  // 停止Agent不会撤回已经提交的视频，仍需读取它的结果。
  const waitingStoppedVideo = run.status === 'stopped' && message.status !== null && isActiveVideoTask(message.status)
  return executing || summarizing || waitingStoppedVideo
}))
// 只锁当前对话的发送，不锁导航；追问和待采用图片属于等待用户输入。
const isConversationExecuting = computed(() => Boolean(runningMessage.value) ||
  userMessages.value.some(message => (message.status && isActiveVideoTask(message.status)) ||
    message.isReplying || message.resultSummaryState === 'processing' ||
    (message.mode === 'video' && !message.taskId)))

watch(
  [() => creationHistoryStore.activeConversationId, isLoadingHistory, runningMessage],
  ([conversationId, loading, message], _previous, onCleanup) => {
    if (!conversationId || loading || !message || !pageActive) return

    // 复用已有状态 SSE；任务状态由下方的 tasks 监听同步，轮次变化再读取完整卡片。
    const controller = new AbortController()
    const buffer = createFrameTextBuffer(text => {
      if (message.runTextDraft) message.runTextDraft.text += text
    })
    const stopProgress = watch(() => videoTasks.runNotices[message.turnId], notice => {
      if (!notice || notice.conversationId !== conversationId || !message.run) return
      if (Date.parse(notice.updatedAt) < Date.parse(message.run.updatedAt)) return
      if (notice.status !== message.run.status || notice.updatedAt !== message.run.updatedAt ||
          (notice.taskId && notice.taskId !== message.taskId) ||
          (notice.summaryState && notice.summaryState !== message.resultSummaryState)) {
        void refreshAutonomousRun(message, 'refresh', controller.signal)
      }
    }, { immediate: true })
    onCleanup(() => {
      controller.abort()
      buffer.reset()
      stopProgress()
      message.runTextDraft = null
    })

    videoTasks.trackRun({ conversationId, turnId: message.turnId, prompt: message.content })

    message.runStreamError = ''
    void observeCreationRunText(conversationId, message.turnId, {
      signal: controller.signal,
      onConnected() { message.runStreamError = '' },
      onConnectionError(error) { buffer.flush(); message.runStreamError = error },
      onEvent(event) {
        if (controller.signal.aborted || !pageActive || creationHistoryStore.activeConversationId !== conversationId) return
        if (event.type === 'snapshot') {
          buffer.reset()
          // 新页面从同一高水位的完整草稿开始；同页断线则走游标补发。
          message.runTextDraft = event.draft
          if (event.expired) {
            message.runStreamError = '实时文字缓存已过期，正在读取已保存结果；不会重新生成。'
            void refreshAutonomousRun(message, 'refresh', controller.signal)
          }
        } else if (event.type === 'end') {
          buffer.reset()
          message.runTextDraft = null
          void refreshAutonomousRun(message, 'refresh', controller.signal)
        } else if (event.type === 'draft' || message.runTextDraft?.phase !== event.phase) {
          buffer.reset()
          message.runTextDraft = { phase: event.phase, text: event.text }
        } else {
          buffer.push(event.text)
        }
      },
    }).catch(() => {
      if (controller.signal.aborted || !pageActive || creationHistoryStore.activeConversationId !== conversationId) return
      message.runStreamError = '实时文字连接不可用，已接收内容保留，进度仍会自动刷新。'
    })
  },
)

async function refreshAutonomousRun(message: userMessage, action: CreationRunAction = 'refresh', signal?: AbortSignal) {
  if (typeof action === 'object' && (isPageBusy.value || isConversationExecuting.value)) return
  const conversationId = creationHistoryStore.activeConversationId!
  if (action !== 'refresh') message.runActionPending = true
  try {
    const snapshot = await requestCreationRun(conversationId, message.turnId, action, signal)
    if (!pageActive || signal?.aborted || creationHistoryStore.activeConversationId !== conversationId || !userMessages.value.includes(message)) return
    if (message.run && Date.parse(snapshot.run.updatedAt) < Date.parse(message.run.updatedAt)) return
    message.run = snapshot.run
    message.runError = ''
    message.assistantContent = snapshot.assistantContent
    message.generationPrompt = snapshot.generationPrompt
    message.imagePrompt = snapshot.imagePrompt ?? null
    message.referenceImage = snapshot.referenceImage
    message.resultSummary = snapshot.resultSummary ?? null
    message.resultSummaryState = snapshot.resultSummaryState ?? 'idle'
    message.resultReview = snapshot.resultReview ?? null
    message.imageObservation = snapshot.imageObservation ?? null
    message.resultSummaryError = snapshot.resultSummaryError ?? ''
    if (snapshot.task) {
      const isNewTask = message.taskId !== snapshot.task.taskId
      message.taskId = snapshot.task.taskId
      message.status = snapshot.task.status
      message.duration = snapshot.task.duration
      message.executionState = 'submitted'
      if (snapshot.task.assetId) message.videoUrl = getAssetFileUrl(snapshot.task.assetId)
      if (isNewTask) void trackVideoTask(message, conversationId)
    }
    if (runningMessage.value !== message) message.runStreamError = ''
    videoTasks.markRunRead(message.turnId, snapshot.run.updatedAt)
  } catch (error) {
    if (signal?.aborted || !pageActive || creationHistoryStore.activeConversationId !== conversationId) return
    message.runError = error instanceof Error ? error.message : '进度读取失败，后台执行不受影响'
  } finally {
    if (action !== 'refresh') message.runActionPending = false
  }
}

// 当前这一步先串行处理提交、回复和历史读取，
// 防止上一轮还没回复，就把下一轮提交给模型。
const isPageBusy = computed(() => {
  return (
    deletingId.value !== null ||
    isSubmitting.value ||
    isRequestingImage.value ||
    isLoadingHistory.value ||
    userMessages.value.some(
      (message) => message.isReplying || message.isCreatingTask || message.isCheckingSubmission || message.isSummarizingResult || message.runActionPending,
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
// 滚到底部时，卡片测量、媒体加载和增量文字可能继续撑高列表。
// 只在用户原本贴底时跟随，向上查看历史后不抢回滚动位置。
watch(generationArea, (area, _, onCleanup) => {
  const stream = area?.firstElementChild
  if (!area || !stream || typeof ResizeObserver === 'undefined') return
  let pinned = false
  const rememberPosition = () => {
    pinned = area.scrollHeight - area.scrollTop - area.clientHeight <= 4
  }
  const observer = new ResizeObserver(() => {
    if (pinned && userMessages.value.length >= 20) area.scrollTop = area.scrollHeight
  })
  area.addEventListener('scroll', rememberPosition, { passive: true })
  observer.observe(stream)
  onCleanup(() => {
    observer.disconnect()
    area.removeEventListener('scroll', rememberPosition)
  })
})
const conversationList = ref<{ locate(id: string, align: 'center' | 'end'): boolean }>()
function scrollToLatest() {
  const latest = userMessages.value[userMessages.value.length - 1]
  if (latest && conversationList.value?.locate(latest.turnId, 'end')) return
  if (generationArea.value) generationArea.value.scrollTop = generationArea.value.scrollHeight
}
// 只记录当前页面主动发起、允许终态说明的任务；离页后不自动调用模型。
const summarizeTaskIds = new Set<string>()

// 回到历史对话时只恢复已有任务的查询，不重发模型请求或创建视频。
function resumeVisibleVideoTasks() {
  for (const message of userMessages.value) {
    if (message.taskId && (message.status === 'queued' || message.status === 'running' || videoTasks.tasks[message.taskId])) {
      void trackVideoTask(message, creationHistoryStore.activeConversationId!)
    }
  }
}
// 状态文字函数
function getStatusText(status: VideoTaskStatus | null){
    if (status === null) return '尚未创建视频任务'
    if(status==='queued') return '排队中'
    if(status==='running') return '生成中'
    if(status==='succeeded') return '已完成'
    if(status==='failed') return'生成失败'
    return '已取消'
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
    videoTasks.acceptCancellation(message.taskId)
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
  if(!message || message.mode !== 'video' || isPageBusy.value || isConversationExecuting.value || message.requestError) return
  const conversationId = creationHistoryStore.activeConversationId!
  if(message.status === 'queued' || message.status === 'running'){//任务在进行中，直接退出
    return
  }
  await submitDirectVideo(message, conversationId)
}

// 首次提交与用户明确点击重新生成共用；请求失败时保留已有视频，不伪造任务终态。
async function submitDirectVideo(message: userMessage, conversationId: string) {
  message.isCreatingTask = true
  message.requestError = ''
  try {
    const task = await createVideoTask({
      prompt: message.content,
      ...(message.settings ? { settings: message.settings } : {}),
      ratio: message.ratio,
      turnId: message.turnId,
    })
    // 使用新任务的 ID 替换旧任务 ID
    message.taskId = task.taskId
    message.status = task.status
    message.videoUrl = ''
    await trackVideoTask(message, conversationId)
  } catch (error) {
    message.requestError = `未获得有效的提交确认：${error instanceof Error ? error.message : '请求失败'}。可能已消耗额度。`
  } finally {
    message.isCreatingTask = false
  }
}

// 只读当前对话已有记录，绝不将“查询不到”转换成再次POST。
async function checkDirectSubmission(message: userMessage) {
  if (isPageBusy.value) return
  const conversationId = creationHistoryStore.activeConversationId!
  message.isCheckingSubmission = true
  try {
    const detail = await getConversationDetail(conversationId)
    if (!pageActive || creationHistoryStore.activeConversationId !== conversationId || !userMessages.value.includes(message)) return
    const turn = detail.turns.find(turn => turn.id === message.turnId)
    const tasks = turn?.generationTasks ?? []
    const task = tasks[tasks.length - 1]
    if (!task || task.id === message.taskId) {
      message.requestError = '尚未查到本次提交的新任务。请稍后再查询；不要连续重新生成。'
      return
    }
    message.taskId = task.id
    message.status = task.status
    message.videoUrl = task.asset ? getAssetFileUrl(task.asset.id) : task.videoUrl ?? ''
    message.duration = task.duration
    message.requestError = ''
    await trackVideoTask(message, conversationId)
  } catch {
    message.requestError = '本轮任务查询失败，提交结果仍待确认；稍后可再次查询，不会重新生成。'
  } finally {
    message.isCheckingSubmission = false
  }
}


function getRatioClass(ratio: VideoRatio) {
  if (ratio === '9:16') return 'ratio-portrait'
  if (ratio === '1:1') return 'ratio-square'
  return 'ratio-landscape'
}

// 生成响应/历史只注册已有任务；首次GET和全局SSE连接属于应用Store。
function trackVideoTask(message: userMessage, conversationId: string, summarizeWhenDone = false) {
  if (summarizeWhenDone) summarizeTaskIds.add(message.taskId!)
  return videoTasks.track({ taskId: message.taskId!, conversationId, turnId: message.turnId,
    prompt: message.content, status: message.status!, videoUrl: message.videoUrl, duration: message.duration })
}

watch(() => userMessages.value.map(message => message.taskId ? videoTasks.tasks[message.taskId] : undefined), () => {
  // 只投影当前对话；其他对话的后台更新不会写进这组消息。
  for (const message of userMessages.value) {
    const task = message.taskId ? videoTasks.tasks[message.taskId] : undefined
    if (!task) continue
    message.status = task.status
    message.videoUrl = task.videoUrl
    message.duration = task.duration
    if (isTerminalStatus(task.status) && summarizeTaskIds.delete(task.taskId) && message.mode === 'agent' && message.canSummarizeResult)
      void summarizeAgentResult(message)
  }
}, { deep: true })

function isTerminalStatus(status: VideoTaskStatus | null) {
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
    message.resultReview = reply.resultReview ?? null
    message.imageObservation = reply.imageObservation ?? null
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
  const buffer = createFrameTextBuffer(text => {
    if (!controller.signal.aborted) message.replyDraft += text
  })

  message.isReplying = true
  message.replyError = ''
  message.replyDraft = ''

  try {
    await nextTick()

    scrollToLatest()

    const reply = await requestConversationReply(
      conversationId,
      turnId,
      {
        signal: controller.signal,

        // API 每解析出一个 delta，就调用这个函数。
        onDelta(text) {
          if (controller.signal.aborted) return

          buffer.push(text)
        },
      },
    )

    if (controller.signal.aborted) return

    // 只有收到 done，await 才取得最终结果。
    buffer.reset()
    await applyAgentReply(message, reply, conversationId)
    if (message.isImageReply) {
      // 只读刷新原卡片的状态和次数，继续生成仍由后端confirmImage负责。
      await Promise.all(userMessages.value.filter(item => item.run?.status === 'awaiting_image_approval')
        .map(item => refreshAutonomousRun(item)))
    }
  } catch (error) {
    // 主动离开页面不显示“生成失败”。
    if (controller.signal.aborted) return

    // 保留已经收到的片段，方便查看。
    buffer.flush()
    // assistantContent 仍为 null，不开放生成按钮。
    message.replyError =
      error instanceof Error
        ? error.message
        : '读取回复失败'
  } finally {
    buffer.reset()
    message.isReplying = false

    if (replyController === controller) {
      replyController = null
    }
  }
}

// 即时回复、主动确认共用结果映射；这里仅展示/查询任务，不创建付费任务。
async function applyAgentReply(message: userMessage, reply: ConversationReply, conversationId: string) {
  message.assistantContent = reply.assistantContent
  message.generationPrompt = reply.generationPrompt
  message.imagePrompt = reply.imagePrompt ?? null
  message.referenceImage = reply.referenceImage ?? null
  message.action = reply.action
  message.executionState = reply.executionState
  message.resultSummary = reply.resultSummary ?? null
  message.resultSummaryError = reply.resultSummaryError ?? ''
  message.resultSummaryState = reply.resultSummaryState ?? 'idle'
  message.resultReview = reply.resultReview ?? null
  message.imageObservation = reply.imageObservation ?? null
  message.canSummarizeResult = reply.canSummarizeResult ?? false
  message.replyDraft = ''
  message.requestError = reply.executionError || (reply.executionState === 'unconfirmed'
    ? '生成提交结果待确认，系统不会自动重试。请先检查历史任务。' : '')
  if (reply.task) {
    message.taskId = reply.task.taskId
    message.status = reply.task.status
    await trackVideoTask(message, conversationId, true)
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
      !['prepare_video', 'generate_video', 'prepare_image'].includes(message.action ?? '')) return

  message.isCreatingTask = true
  message.requestError = ''

  try {
    // 方案确认走后端统一授权/去重入口，不能直接调用通用视频创建接口。
    const reply = await confirmAgentGeneration(conversationId, message.turnId)
    await applyAgentReply(message, reply, conversationId)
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

async function handleReferenceImage(message: userMessage, method: 'GET' | 'POST') {
  const conversationId = creationHistoryStore.activeConversationId
  if (!conversationId || isPageBusy.value) return
  if (method === 'POST' && message.turnId !== latestAgentTurnId.value) return
  const controller = new AbortController()
  referenceController = controller
  isRequestingImage.value = true
  message.imageRequestError = ''
  try {
    const image = await requestReferenceImage(conversationId, message.turnId, method, controller.signal)
    if (!pageActive || creationHistoryStore.activeConversationId !== conversationId || !userMessages.value.includes(message)) return
    message.referenceImage = image
  } catch (error) {
    if (controller.signal.aborted) return
    message.imageRequestError = `${error instanceof Error ? error.message : '图片请求失败'}。请刷新历史或读取结果，不要重复发起生图。`
  } finally {
    isRequestingImage.value = false
    if (referenceController === controller) referenceController = null
  }
}

function continueFromVideo(message: userMessage) {
  if (isPageBusy.value || message.status !== 'succeeded' || !message.taskId) return
  const index = userMessages.value.indexOf(message)
  imageRevisionDraft.value = null
  imageReplyDismissed.value = true
  videoReferenceDraft.value = { taskId: message.taskId, label: `第 ${index + 1} 轮 · ${message.content.slice(0, 28)}` }
  // 继承来源实际使用的首帧，不把视频URL当作图片，也不用最后一轮的图。
  firstFrameOverride.value = message.referenceImage?.status === 'succeeded'
    ? message.referenceImage.assetId : message.firstFrameAssetId ?? null
  composer.value?.beginVideoReference(message.ratio)
}

function selectReferenceImage(message: userMessage) {
  const image = message.referenceImage
  if (isPageBusy.value || image?.status !== 'succeeded' || !image.assetId) return
  imageRevisionDraft.value = null
  imageReplyDismissed.value = true
  // 复用原首帧覆盖值，不能调用生图/确认视频，也不改写历史轮次。
  firstFrameOverride.value = image.assetId
  composer.value?.useSavedFirstFrame()
}

function modifyImagePlan(message: userMessage) {
  imageRevisionDraft.value = null
  imageReplyDismissed.value = true
  // 只准备输入，不生图。已有新图就以新图继续修改，否则沿用本轮原图。
  firstFrameOverride.value = message.referenceImage?.status === 'succeeded'
    ? message.referenceImage.assetId : message.firstFrameAssetId ?? null
  videoReferenceDraft.value = null
  composer.value?.restoreInput({ prompt: `参考画面要求：${message.imagePrompt}\n视频运动要求：${message.generationPrompt}\n先修改参考图方案，暂不生成。修改要求：`, image: null, mode: 'agent', ratio: message.ratio })
}

function reviseAutonomousImage(message: userMessage) {
  if (isPageBusy.value) return
  // 按钮仅在本轮有成功图片且等待采用时展示。选择本身不请求模型，也不停止旧任务。
  firstFrameOverride.value = message.referenceImage!.assetId
  videoReferenceDraft.value = null
  imageRevisionDraft.value = { turnId: message.turnId, label: `第 ${userMessages.value.indexOf(message) + 1} 轮 · ${message.content.slice(0, 28)}` }
  composer.value?.restoreInput({ prompt: '', image: null, mode: 'agent', ratio: message.ratio })
  composer.value?.useSavedFirstFrame()
}

function replyToReferenceImage(message: userMessage) {
  if (isPageBusy.value) return
  imageRevisionDraft.value = null
  videoReferenceDraft.value = null
  imageReplyDismissed.value = false
  composer.value?.beginImageReply(message.turnId)
}

// 提交表单
async function handleSubmit(data: CreationDraft) {
  if (isPageBusy.value || isConversationExecuting.value) return
  isSubmitting.value = true

  let newMessage: userMessage | null = null
  let conversationId = creationHistoryStore.activeConversationId

  try {
    let turnId = ''
    let videoReference: VideoReference | null = null
    let run: CreationRun | null = null
    let savedPrompt = data.prompt
    const revision = imageRevisionDraft.value

    // 先上传，再保存轮次。失败就停止，绝不能悄悄降级成纯文本付费生成。
    const imageId = data.imageReply ? null : data.image ? (await uploadCreationImage(data.image)).id : firstFrameAssetId.value
    if (!pageActive) return
    firstFrameOverride.value = imageId

    const conversationInput = {
      prompt: data.prompt,
      ...(data.mode === 'agent' && data.settings ? { settings: data.settings } : {}),
      mode: data.mode,
      ratio: data.ratio,
      firstFrameAssetId: imageId,
      ...(videoReferenceDraft.value ? { sourceTaskId: videoReferenceDraft.value.taskId } : {}),
      ...(revision ? { sourceImageTurnId: revision.turnId } : {}),
      ...(data.imageReply ? { imageReply: true, replyImageTurnId: data.replyImageTurnId }
        : { autonomyConsent: data.mode === 'agent' ? data.autonomyConsent : undefined }),
    }

    if (conversationId) {
      // 场景：当前已经打开了一条对话
      // 只需要在该对话中增加一个新轮次
      const newTurn = await addConversationTurn(
        conversationId,
        conversationInput,
      )

      turnId = newTurn.id
      videoReference = newTurn.videoReference ?? null
      run = newTurn.run ?? null
      if (run) videoTasks.trackRun({ conversationId, turnId, prompt: savedPrompt })
      if (revision) {
        savedPrompt = newTurn.prompt
        const source = userMessages.value.find(message => message.turnId === revision.turnId)!
        source.run = { ...source.run!, status: 'stopped', stopRequested: true, message: '已转入新一轮参考图修改，不再生成旧方案的视频。' }
        imageRevisionDraft.value = null
      }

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
      run = firstTurn.run ?? null
      conversationId = newConversation.id
      if (run) videoTasks.trackRun({ conversationId, turnId, prompt: savedPrompt })

      // 重新读取左侧历史列表，让新对话马上显示出来
      await creationHistoryStore.loadConversations()

      // 将刚创建的数据库对话设置为当前对话
      if (pageActive) creationHistoryStore.activeConversationId = newConversation.id
    }

    // 先把本轮用户消息显示到页面中
    newMessage = reactive<userMessage>({
      isImageReply: Boolean(data.imageReply),
      turnId,
      taskId: null,
      content: savedPrompt,
      mode: data.mode,
      firstFrameAssetId: imageId,
      videoReference,
      run,
      imageUrl: imageId ? getAssetFileUrl(imageId) : '',
      videoUrl: '',
      status: null,
      ratio: data.ratio,
      settings: data.settings,
      duration:null,
      isCreatingTask: false,
      requestError: '',
      assistantContent: null,
      generationPrompt: null,
      imagePrompt: null,
      referenceImage: null,
      action: null,
      executionState: 'idle',
      resultSummary: null,
      resultSummaryError: '',
      resultSummaryState: 'idle',
      resultReview: null,
      canSummarizeResult: false,
      isSummarizingResult: false,
      isReplying: false,
      replyError: '',
      replyDraft: '',
    })

    userMessages.value.push(newMessage)
    // 保存成功后以轮次为准；删除最后一轮时，也能回到上一轮的图片。
    firstFrameOverride.value = undefined
    videoReferenceDraft.value = null

    if (data.mode === 'video') {
      await submitDirectVideo(newMessage, conversationId)
    }

    if (run && pageActive) {
      await refreshAutonomousRun(newMessage)
    } else if (data.mode === 'agent' && pageActive) {
      await requestAgentReply(turnId)
    }

    await nextTick()

    scrollToLatest()
  } catch (error) {
     console.error('提交创作内容失败', error)
    if (pageActive && !newMessage) composer.value?.restoreInput(data)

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
    videoTasks.forgetTurn(conversationId, turnId)
    if (!pageActive || creationHistoryStore.activeConversationId !== conversationId) return
    // 删除成功后重新查询数据库
    const messages = await creationHistoryStore.loadConversation(conversationId)
    if (!pageActive || creationHistoryStore.activeConversationId !== conversationId) return
    userMessages.value = messages
    resumeVisibleVideoTasks()
  }catch(error){
    console.error('删除创作内容失败', error)
    window.alert(
      error instanceof Error
        ? error.message
        : '删除创作内容失败',
    )
  }
}

async function removeConversation(id: string) {
  if (isPageBusy.value) return window.alert('请等待当前请求完成')
  const history = creationHistoryStore
  const item = history.conversations.find(row => row.id === id)
  if (!item || !window.confirm(`删除创作记录「${item.title}」及全部对话内容？\n已保存到资产库的视频会保留。此操作无法撤销。`)) return
  deletingId.value = id
  try {
    await deleteConversation(id)
    history.conversations = history.conversations.filter(row => row.id !== id)
    videoTasks.forgetConversation(id)
    if (history.activeConversationId === id) {
      history.startNewConversation()
      userMessages.value = []
      summarizeTaskIds.clear()
    }
  } catch (error) {
    if (pageActive) window.alert(error instanceof Error ? error.message : '删除创作记录失败')
    return
  } finally {
    deletingId.value = null
  }
  if (pageActive && route.query.conversationId === id) void router.replace({ name: 'create' })
}

function startNewChat(){
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }
  // 表示接下来要创建一条新对话
  creationHistoryStore.startNewConversation()
  void router.push({ name: 'create' })
  // 清空页面显示
  userMessages.value = []

  summarizeTaskIds.clear()
}

function markVisibleConversationRead(conversationId: string) {
  videoTasks.markConversationRead(conversationId, userMessages.value.flatMap(message =>
    message.run ? [{ turnId: message.turnId, updatedAt: message.run.updatedAt }] : []))
}

function selectConversation(id: string) {
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }
  // 点击当前对话不会改变URL，也就不会触发下方watch；这里直接清除它的标记。
  if (id === creationHistoryStore.activeConversationId) {
    markVisibleConversationRead(id)
  } else {
    void router.push({ name: 'create', query: { conversationId: id } })
  }
}

async function selectChat(id: string) {
  if (isPageBusy.value) {
    window.alert('请等待当前请求完成')
    return
  }

  isLoadingHistory.value = true
  summarizeTaskIds.clear()

  try {
    const messages = await creationHistoryStore.loadConversation(id)
    if (!pageActive) return
    creationHistoryStore.activeConversationId = id
    userMessages.value = messages
    resumeVisibleVideoTasks()
    markVisibleConversationRead(id)
  } catch (error) {
    if (!pageActive) return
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
    if (!pageActive) return

    const conversationId = typeof route.query.conversationId === 'string'
      ? route.query.conversationId : creationHistoryStore.activeConversationId

    if (conversationId) {
      const messages = await creationHistoryStore.loadConversation(conversationId)
      if (!pageActive) return
      creationHistoryStore.activeConversationId = conversationId
      userMessages.value = messages
      resumeVisibleVideoTasks()
      markVisibleConversationRead(conversationId)
    }
  } catch (error) {
    if (!pageActive) return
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
  // 从历史地址进入只恢复对话，不消费首页遗留输入或隐式发起模型请求。
  if (typeof route.query.conversationId === 'string') return
  const draft = creationDraftStore.takeDraft()

  if (draft) {
    await handleSubmit(draft)
  }
})

onBeforeUnmount(()=>{
  pageActive = false
    // 释放浏览器接收连接，后端仍继续生成和保存。
  replyController?.abort()
  referenceController?.abort()
  summarizeTaskIds.clear()
})

// 对话选择使用URL入口；忙碌时保留原对话，不提前清除其他对话的完成标记。
onBeforeRouteUpdate(to => {
  if (isPageBusy.value && to.query.conversationId !== route.query.conversationId) {
    window.alert('请等待当前请求完成')
    return false
  }
})
watch(() => route.query.conversationId, id => {
  if (typeof id === 'string' && id !== creationHistoryStore.activeConversationId) void selectChat(id)
})
watch([() => route.query.turnId, userMessages], async ([id]) => {
  if (typeof id !== 'string') return
  await nextTick()
  if (!conversationList.value?.locate(id, 'center')) {
    document.getElementById('turn-' + id)?.scrollIntoView({ block: 'center' })
  }
})

</script>

<style scoped>
.is-target-turn {
  outline: 1px solid #b9e4f2;
  outline-offset: 8px;
  border-radius: 16px;
}
.create-page {
  display: flex;
  height: 100dvh;
  overflow: hidden;
}
.create-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: #f7f9fc;
}
.create-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  min-height: 76px;
  padding: 18px 36px;
  border-bottom: 1px solid #e9edf3;
  background: #ffffffb8;
}
.create-header > div {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 14px;
}
.create-header h1 {
  margin: 0;
  color: #233248;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.5px;
}
.create-header span {
  color: #8a96a7;
  font-size: 12px;
}
.workspace-label {
  padding: 6px 10px;
  border: 1px solid #e5edf3;
  border-radius: 7px;
  white-space: nowrap;
}
.generation-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #d1dbe5 transparent;
}
.generation-stream {
  width: 100%;
  max-width: 920px;
  min-height: 100%;
  margin: 0 auto;
  padding: 28px 32px 24px;
}
.creation-empty {
  display: flex;
  min-height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 90px 16px;
  text-align: center;
}
.empty-spark {
  display: grid;
  width: 56px;
  height: 56px;
  place-items: center;
  color: #16a7d0;
  font-size: 32px;
  background: #e8f7fd;
  border: 1px solid #d4eef8;
  border-radius: 18px;
}
.creation-empty h2 {
  margin: 24px 0 12px;
  color: #233248;
  font-size: 25px;
  font-weight: 600;
}
.creation-empty p {
  margin: 0;
  color: #8a96a7;
  font-size: 14px;
  line-height: 1.8;
}
/* 输入区参与纵向布局，不浮盖在视频上；只有对话内容独立滚动。 */
.inputComposer-area {
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
  padding: 10px 32px 12px;
  flex-shrink: 0;
}
.composer-shortcut {
  margin: 8px 0 0;
  color: #9ba7b6;
  text-align: center;
  font-size: 10px;
}
.conversation {
  margin-bottom: 36px;
}
.conversation:last-child {
  margin-bottom: 0;
}
.user-message-row {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 24px;
}
.user-message-content {
  display: flex;
  flex-direction: column;
  max-width: 75%;
  align-items: flex-end;
  gap: 8px;
}
.user-message-image {
  width: 64px;
  height: 64px;
  border-radius: 10px;
  object-fit: cover;
}
.user-message-text {
  padding: 12px 18px;
  color: #28475b;
  font-size: 14px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  background: #e8f4fb;
  border: 1px solid #deedf6;
  border-radius: 16px 16px 4px 16px;
}
.saved-video-reference { max-width: 100%; color: #7f93a2; font-size: 12px; line-height: 1.6; }
.saved-video-reference summary { cursor: pointer; }
.saved-video-reference p { margin: 8px 0 0; padding: 10px 12px; white-space: pre-wrap; overflow-wrap: anywhere; background: #f3f7fa; border-radius: 8px; color: #506879; }
.model-res {
  width: 100%;
}
.assistant-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin-bottom: 12px;
}
.assistant-avatar {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  color: #119dc7;
  background: #e5f5fc;
  border: 1px solid #d6edf7;
  border-radius: 9px;
  font-size: 18px;
}
.assistant-name {
  color: #34475f;
  font-size: 13px;
  font-weight: 600;
}
.model-reply {
  margin: 0;
  padding-left: 3px;
  color: #8a97a7;
  font-size: 11px;
  line-height: 1.6;
}
.agent-plan {
  padding: 20px 22px;
  background: white;
  border: 1px solid #e4eaf1;
  border-radius: 16px;
  box-shadow: 0 2px 6px rgb(31 51 73 / 2%);
}
.agent-plan.image-reply {
  padding: 16px 18px;
  box-shadow: none;
}
.agent-plan-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  color: #3e526a;
  font-size: 12px;
  font-weight: 600;
}
.agent-plan-title::before {
  width: 4px;
  height: 12px;
  content: "";
  background: #55bfdc;
  border-radius: 2px;
}
.agent-reply-content {
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.9;
  color: #40516a;
}
.agent-reply-content:not(.markdown-text) { white-space: pre-wrap; }
.agent-reply-content.is-streaming::after {
  content: '▍';
  margin-left: 2px;
  color: #10a9c8;
  animation: stream-cursor 1s step-end infinite;
}
@keyframes stream-cursor {
  50% { opacity: 0; }
}
.agent-note {
  margin: 0 0 12px;
  color: #8b98a8;
  font-size: 12px;
  line-height: 1.7;
}
.agent-followup-hint {
  margin: 16px 0 0;
  padding-top: 12px;
  border-top: 1px solid #edf1f5;
}
.agent-error {
  margin: 12px 0;
  color: #c65151;
  font-size: 13px;
  white-space: pre-wrap;
  line-height: 1.7;
}
.agent-plan button,
.agent-error button {
  margin-top: 10px;
  padding: 9px 14px;
  color: #168daf;
  background: #eff9fd;
  border: 1px solid #cdeaf5;
  border-radius: 8px;
  font-size: 12px;
}
/* 横屏保持适中的结果卡宽度，竖屏/方形卡片单独收窄，不强行拉成横屏。 */
.direct-submission {
  margin-top: 16px;
  padding: 16px 18px;
  border: 1px solid #efd8ae;
  border-radius: 12px;
  background: #fffaf1;
  color: #85612b;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.direct-submission p { margin: 8px 0; line-height: 1.7; }
.direct-submission button { margin-top: 4px; padding: 7px 12px; border: 1px solid #e4cfaa; border-radius: 6px; background: white; color: inherit; cursor: pointer; }
.direct-submission button:disabled { opacity: .55; cursor: default; }
.generation-result {
  width: min(100%, 720px);
  margin-top: 18px;
  padding: 0 10px;
  overflow: hidden;
  background: white;
  border: 1px solid #e1e8f0;
  border-radius: 16px;
  box-shadow: 0 4px 16px rgb(31 51 73 / 3%);
}
.generation-result:has(.ratio-square) {
  width: min(100%, 440px);
}
.generation-result:has(.ratio-portrait) {
  width: min(100%, 280px);
}
.task-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 6px;
  color: #3b4d63;
  font-size: 13px;
}
.task-header > span:first-child {
  font-weight: 600;
}
.task-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  color: #208cab;
  background: #edf8fc;
  border-radius: 6px;
  font-size: 11px;
  white-space: nowrap;
}
.task-status::before {
  width: 5px;
  height: 5px;
  content: "";
  background: currentColor;
  border-radius: 50%;
}
.task-status.is-succeeded {
  color: #27916b;
  background: #edf8f2;
}
.task-status.is-failed {
  color: #c65d5d;
  background: #fff2f1;
}
.task-status.is-cancelled {
  color: #8c96a3;
  background: #f0f3f6;
}
.video-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  margin: 0 auto;
  padding: 0;
  overflow: hidden;
  color: #7b90a7;
  font-size: 13px;
  text-align: center;
  background: #edf3f8;
  border-radius: 10px;
}
.video-placeholder > span {
  padding: 24px;
  line-height: 1.8;
}
.ratio-landscape {
  aspect-ratio: 16 / 9;
}
.ratio-square {
  aspect-ratio: 1 / 1;
}
.ratio-portrait {
  aspect-ratio: 9 / 16;
}
.generated-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #111;
}
.failed-message {
  color: #c65d5d;
}
.task-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 6px 14px;
  color: #8a97a7;
  font-size: 11px;
}
.task-footer > span {
  margin-right: auto;
}
.task-actions {
  display: flex;
  gap: 8px;
}
.task-footer button {
  padding: 7px 10px;
  color: #61758b;
  background: #f7f9fb;
  border: 1px solid #e5ebf1;
  border-radius: 7px;
  font-size: 12px;
  transition: background-color 150ms ease;
}
.task-footer button:hover {
  background: #edf3f7;
}
.task-footer .edit-button {
  color: white;
  background: #14a5cf;
  border-color: #14a5cf;
}
.task-footer .edit-button:hover {
  background: #1094bc;
}
.task-footer .delete-button {
  color: #9aa5b2;
  background: transparent;
  border-color: transparent;
}
.task-footer .delete-button:hover {
  color: #c65d5d;
  background: #fff4f3;
}
.create-content button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
@media (max-width: 1360px) {
  .create-header {
    min-height: 66px;
    padding: 16px 24px;
  }
  .generation-stream {
    padding: 24px 24px 20px;
  }
  .inputComposer-area {
    padding: 8px 24px 10px;
  }
  .create-header > div > span {
    display: none;
  }
}
</style>
