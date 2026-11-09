<script setup lang="ts">
import { ref, watch } from 'vue'
import type { CreationRun, RunTextDraft, VideoSearchMatch } from '@/shared/api/creationRuns'
import { getAssetFileUrl } from '@/shared/api/assets'
import type { ReferenceImage, AgentResultState } from '@/shared/api/conversations'
import type { VideoResultReview as ResultReview } from '@/shared/api/videoResultReview'
import VideoResultReview from './VideoResultReview.vue'
import ImageObservation from './ImageObservation.vue'
import MarkdownText from './MarkdownText.vue'
import type { ImageObservation as ImageObservationData } from '@/shared/api/imageObservation'
const props = defineProps<{ run: CreationRun; image?: ReferenceImage | null; prompt?: string | null; error?: string; busy?: boolean; canModify?: boolean;
  resultSummary?: string | null; resultSummaryState?: AgentResultState; resultSummaryError?: string;
  resultReview?: ResultReview | null;
  imageObservation?: ImageObservationData | null;
  draft?: RunTextDraft | null; streamError?: string; imagePrompt?: string | null }>()
defineEmits<{ stop: []; refresh: []; confirmImage: [assetId: string]; modifyImage: []; replyImage: []; referenceVideo: [source: VideoSearchMatch] }>()
// 正在读流式方案的用户，完成后直接看到正式内容；冷读历史仍保持折叠。
const streamedPlan = ref(false)
watch(() => props.draft?.phase, phase => { if (phase === 'planning') streamedPlan.value = true }, { immediate: true })
const labels: Record<CreationRun['status'], string> = {
  queued: '等待开始', running: '正在创作', awaiting_image_approval: '等待采用参考图', waiting_video: '视频生成中', needs_input: '等待补充',
  completed: '已完成', failed: '执行未完成', stopped: '已停止', unconfirmed: '结果待确认',
}
</script>

<template>
  <section class="autonomous-run-card">
    <header><strong>自主创作</strong><span>{{ labels[run.status] }}</span></header>
    <p class="run-policy">已授权：至多1张图片＋1个5秒视频 · 决策/理解调用（含确认识别/核对/收尾）{{ run.decisionCount }}/4 · 不自动付费重试</p>
    <details v-if="run.taskBrief" class="task-brief">
      <summary>本轮创作要求</summary>
      <p>{{ run.taskBrief.goal }}</p>
      <ul><li v-for="item in run.taskBrief.requirements" :key="item.key">{{ item.text }}</li></ul>
    </details>
    <details v-if="run.sourceVideoContext" class="source-video-context">
      <summary>引用视频的观察依据</summary>
      <p v-if="!run.sourceVideoContext.source">来源当前不可用，没有自动换用其他视频。</p>
      <template v-else>
        <small>{{ run.sourceVideoContext.source.name }}</small>
        <p v-if="!run.sourceVideoContext.observations.length">暂无已保存的观察，当前仅引用原生成方案。</p>
        <article v-for="(item, index) in run.sourceVideoContext.observations" :key="index">
          <small>{{ item.source === 'result_review' ? '生成后画面核对' : item.mode === 'transcribe' ? '转写观察' : '画面／声音观察' }} · 已保存记录</small>
          <small v-if="item.question">{{ item.question }}</small>
          <MarkdownText :content="item.content" />
        </article>
      </template>
    </details>
    <details v-if="run.videoSearch" class="video-search">
      <summary>素材检索 · {{ run.videoSearch.matches.length }} 个候选</summary>
      <small>本对话 {{ run.videoSearch.totalVideos }} 条成功视频，{{ run.videoSearch.observedVideos }} 条有已保存观察；按关键词匹配，不代表内容已确认。</small>
      <p v-if="!run.videoSearch.matches.length">未找到匹配，可换更短的关键词；没有观察的素材目前只能按名称查找。</p>
      <article v-for="item in run.videoSearch.matches" :key="item.taskId">
        <a :href="getAssetFileUrl(item.assetId)" target="_blank" rel="noopener">{{ item.name }}</a>
        <button type="button" class="reference-video-button" :disabled="busy || canModify === false" @click="$emit('referenceVideo', item)">引用此方案</button>
        <small>命中：{{ item.matchedKeywords.join('、') }}<template v-if="item.missingKeywords.length"> · 未命中：{{ item.missingKeywords.join('、') }}</template></small>
        <p v-for="(evidence, index) in item.evidence" :key="index">{{ evidence.kind === 'name' ? '名称' : evidence.kind === 'result_review' ? '生成后画面核对' : evidence.kind === 'transcribe' ? '转写观察' : '画面／声音观察' }}：{{ evidence.text }}</p>
      </article>
    </details>
    <div v-if="draft?.phase === 'planning'" class="run-draft">
      <strong>正在整理方案 · 临时草稿</strong>
      <MarkdownText :content="draft.text || '正在等待模型文字…'" /><span class="stream-cursor"></span>
      <small>草稿尚未完成校验，不代表已执行生成。</small>
    </div>
    <ol>
      <li v-for="step in run.steps" :key="step.id" :class="step.status">
        <strong>{{ step.action === 'prepare_image' ? '参考图' : '视频' }} · {{ step.status === 'succeeded' ? '已完成' : step.status === 'running' ? '处理中' : step.status === 'failed' ? '失败' : '待确认' }}</strong>
        <p>{{ step.text }}</p><p v-if="step.error" class="run-error">{{ step.error }}</p>
      </li>
    </ol>
    <img v-if="image?.status === 'succeeded' && image.assetId" :src="getAssetFileUrl(image.assetId)" alt="本次自主创作生成的参考图" />
    <details v-if="imagePrompt && draft?.phase !== 'planning'" :open="streamedPlan"><summary>已校验的参考图要求</summary><p>{{ imagePrompt }}</p></details>
    <details v-if="prompt && draft?.phase !== 'planning'" :open="streamedPlan && !imagePrompt"><summary>本轮视频生成要求</summary><p>{{ prompt }}</p></details>
    <MarkdownText v-if="run.message" class="run-message" :content="run.message" />
    <div v-if="draft?.phase === 'summary' && resultReview?.state === 'completed'" class="run-draft">
      <strong>Agent 正在整理结果说明</strong><MarkdownText :content="draft.text || '正在等待说明文字…'" /><span class="stream-cursor"></span>
      <small>文字仍在接收，视频是否成功以实际结果卡片为准。</small>
    </div>
    <p v-else-if="resultSummaryState === 'processing'" class="run-policy">Agent 正在交付结果，必要时核对本次视频画面；视频状态以结果卡片为准。</p>
    <!-- 未核对时展示下面的程序提示，不复述模型输出的任务元数据。旧版无review的说明仍可读取。 -->
    <div v-if="resultSummary && (!resultReview || resultReview.state === 'completed')" class="run-summary"><strong>画面反馈</strong><MarkdownText :content="resultSummary" /></div>
    <VideoResultReview v-if="resultReview" :review="resultReview" />
    <ImageObservation v-if="imageObservation" :observation="imageObservation" />
    <p v-if="resultSummaryError" class="run-error">{{ resultSummaryError }}</p>
    <p v-if="error" class="run-error">{{ error }}</p>
    <p v-if="streamError" class="run-policy">{{ streamError }}</p>
    <div class="run-actions">
      <button v-if="run.status === 'awaiting_image_approval' && image?.status === 'succeeded' && image.assetId"
        :disabled="busy || run.stopRequested" @click="$emit('confirmImage', image.assetId)">{{ busy ? '正在继续…' : '用这张参考图继续生成5秒视频' }}</button>
      <button v-if="run.status === 'awaiting_image_approval' && image?.status === 'succeeded' && image.assetId"
        class="modify-image-button" :disabled="busy || canModify === false || run.stopRequested" @click="$emit('modifyImage')">修改这张图</button>
      <button v-if="run.status === 'awaiting_image_approval' && image?.status === 'succeeded' && image.assetId"
        class="reply-image-button" :disabled="busy || canModify === false || run.stopRequested" @click="$emit('replyImage')">用文字回复</button>
      <button v-if="['queued', 'running', 'waiting_video', 'awaiting_image_approval'].includes(run.status) || resultSummaryState === 'processing'" :disabled="busy || run.stopRequested" @click="$emit('stop')">{{ run.stopRequested ? '已请求停止' : '停止后续步骤' }}</button>
      <button :disabled="busy" @click="$emit('refresh')">刷新进度（不重新生成）</button>
    </div>
    <p v-if="run.stopRequested" class="run-policy">已提交的生成可能继续，不承诺取消或退款；不会开始后续步骤。</p>
  </section>
</template>

<style scoped>
.autonomous-run-card { padding: 18px; margin-bottom: 14px; border: 1px solid #d8eaf0; border-radius: 14px; background: #fff; color: #345469; font-size: 13px; }
header { display: flex; justify-content: space-between; gap: 12px; }
header span { color: #1583a6; font-size: 12px; }
.run-policy { color: #8799aa; font-size: 11px; line-height: 1.8; }
ol { margin: 14px 0; padding-left: 20px; }
li { padding: 5px 0; }
li p { white-space: pre-wrap; line-height: 1.8; }
.run-message { margin: 13px 0; }
li p { margin: 5px 0; }
.succeeded > strong { color: #428d7d; }
.run-error, .failed > strong { color: #b66556; overflow-wrap: anywhere; }
img { display: block; max-width: 100%; max-height: 280px; object-fit: contain; border-radius: 9px; }
.run-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.run-summary { margin: 12px 0; padding: 12px; border-radius: 9px; background: #f3f9fb; }
.run-summary .markdown-text { margin-top: 6px; }
.run-draft { margin: 12px 0; padding: 12px; background: #f4fafc; border-left: 3px solid #53bfd5; border-radius: 6px; }
.run-draft .markdown-text { margin: 8px 0; }
.run-draft small { color: #8799aa; }
.stream-cursor { display: inline-block; width: 2px; height: 1em; margin-left: 3px; background: #23a5c0; vertical-align: -2px; animation: blink 1s steps(1) infinite; }
@keyframes blink { 50% { opacity: 0; } }
details { margin-top: 12px; color: #73879a; line-height: 1.8; white-space: pre-wrap; }
summary { cursor: pointer; font-size: 12px; }
.video-search small { display: block; color: #8799aa; font-size: 11px; }
.source-video-context { white-space: normal; }
.source-video-context small { display: block; color: #8799aa; font-size: 11px; }
.source-video-context article { margin-top: 10px; }
.video-search article { padding: 9px 0; border-bottom: 1px solid #edf2f5; }
.video-search a { color: #1583a6; }
.reference-video-button { margin-left: 10px; padding: 3px 8px; font-size: 11px; }
.video-search p { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
button { padding: 7px 10px; border: 1px solid #c8e5f0; border-radius: 7px; background: #f2fbff; color: #1583a6; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
</style>
