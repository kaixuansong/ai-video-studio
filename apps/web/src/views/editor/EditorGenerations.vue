<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { requestEditorGenerations, type EditorGeneration, type EditorGenerationSource } from '@/shared/api/editorGenerations'
import { useVideoTasksStore } from '@/stores/videoTasks'
import { getAssetFileUrl } from '@/shared/api/assets'
import AssetThumbnail from './AssetThumbnail.vue'
import VideoSettingsPicker from '@/components/VideoSettingsPicker.vue'
import type { VideoSettings } from '@/shared/api/videoTasks'
const settings = ref<Record<string, VideoSettings>>({})

const props = defineProps<{ projectId: string; refreshKey: number; existingIds: string[]; disabled: boolean }>()
const emit = defineEmits<{
  append: [item: { id: string; assetId: string }]
  preview: [asset: { id: string; name: string; duration: null }]
  revise: [source: EditorGenerationSource]
}>()
const tasks = useVideoTasksStore()
const records = ref<EditorGeneration[]>([])
const error = ref('')
const loading = ref(false)
const submitting = ref('')
let reader: AbortController | null = null
// 提交与读取分开：刷新列表不能取消仍在等待确认回执的POST，更不能自动重发POST。
let submission: AbortController | null = null
const uncertainIds = ref<string[]>([])
const statusLabels = { queued: '排队中', running: '生成中', succeeded: '已生成', failed: '生成失败', cancelled: '已取消' }

function track(items: EditorGeneration[]) {
  for (const item of items) {
    if (!item.task) continue
    void tasks.track({ taskId: item.task.id, conversationId: item.conversationId, turnId: item.id,
      prompt: item.prompt, status: item.task.status, duration: item.task.duration,
      assetId: item.task.assetId, videoUrl: item.task.assetId ? getAssetFileUrl(item.task.assetId) : '' })
  }
}
const displayed = computed(() => records.value.map(item => {
  const live = item.task ? tasks.tasks[item.task.id] : null
  const status = live?.status ?? item.task?.status
  return { ...item, status,
    label: status ? statusLabels[status] : submitting.value === item.id ? '正在提交'
      : item.claimed || uncertainIds.value.includes(item.id) ? '提交结果待确认' : '待确认生成',
    assetId: live?.assetId ?? item.task?.assetId, queryError: live?.queryError,
    taskError: live?.errorMessage || item.task?.error }
}))

async function load() {
  reader?.abort()
  const controller = new AbortController()
  reader = controller
  loading.value = true
  error.value = ''
  try {
    const items = await requestEditorGenerations(props.projectId, controller.signal)
    if (controller.signal.aborted) return
    records.value = items
    track(items)
  } catch (reason) {
    if (!controller.signal.aborted) error.value = reason instanceof Error ? reason.message : '读取失败'
  } finally {
    if (reader === controller) loading.value = false
  }
}

async function generate(item: EditorGeneration) {
  if (props.disabled || submitting.value || item.claimed || uncertainIds.value.includes(item.id)) return
  const controller = new AbortController()
  submission = controller
  submitting.value = item.id
  error.value = ''
  // 请求发出后就锁住该按钮；网络失败不等于服务端没有执行。
  uncertainIds.value.push(item.id)
  try {
    const selected = settings.value[item.id]
    const items = selected ? await requestEditorGenerations(props.projectId, controller.signal, item.id, selected)
      : await requestEditorGenerations(props.projectId, controller.signal, item.id)
    if (controller.signal.aborted) return
    reader?.abort() // 旧GET不能把新提交状态覆盖回“待确认”。
    loading.value = false
    records.value = items
    track(items)
  } catch (reason) {
    if (!controller.signal.aborted) error.value = `${reason instanceof Error ? reason.message : '提交失败'}。请刷新记录查询，不会自动再次生成。`
  } finally {
    if (submission === controller) submitting.value = ''
  }
}
watch(() => props.refreshKey, () => { void load() }, { immediate: true })
onBeforeUnmount(() => { reader?.abort(); submission?.abort() })
</script>

<template>
  <section class="editor-generations">
    <header>
      <strong>项目内生成片段</strong>
      <button type="button" :disabled="loading || !!submitting" @click="load">刷新记录</button>
    </header>
    <p class="hint">先确认生成，再选择是否追加到视频轨末尾。等待时可继续编辑；刷新能找回记录，不自动入轨。</p>
    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="loading && !records.length" class="hint">正在读取创作记录…</p>
    <article v-for="item in displayed" :key="item.id">
      <div class="heading">
        <strong>记录 {{ item.id.slice(-6) }} · {{ item.ratio }}<template v-if="item.task"> · {{ item.task.duration }}秒 · {{ item.task.resolution ?? '480p' }}</template></strong>
        <span>{{ item.label }}</span>
      </div>
      <details><summary>查看生成要求</summary><p>{{ item.prompt }}</p></details>
      <figure v-if="item.firstFrameAssetId" class="generation-first-frame">
        <img :src="getAssetFileUrl(item.firstFrameAssetId)" alt="该条生成建议保存的首帧" />
        <figcaption>该条建议的固定首帧 · 不随输入区换图改变</figcaption>
      </figure>
      <details v-if="item.reference" class="source-reference">
        <summary>引用来源：记录 {{ item.reference.sourceTurnId.slice(-6) }} · {{ item.reference.ratio }}</summary>
        <p>{{ item.reference.prompt }}</p>
        <p class="hint">引用的是生成方案，不是视频画面；新旧结果分别保留。</p>
      </details>
      <button v-if="item.status === 'succeeded' && item.assetId" type="button" class="preview-generated-video" :disabled="disabled"
        @click="emit('preview', { id: item.assetId, name: 'AI生成片段', duration: null })">
        <AssetThumbnail :asset-id="item.assetId" />
        <span>在预览区查看 · 不加入时间线</span>
      </button>
      <p v-if="item.error || item.taskError" class="error">{{ item.error || item.taskError }}</p>
      <template v-if="item.queryError && item.task">
        <p class="error">{{ item.queryError }}</p>
        <button type="button" @click="tasks.refresh(item.task.id)">重新查询原任务</button>
      </template>
      <template v-if="!item.claimed && !item.task && !uncertainIds.includes(item.id)">
        <VideoSettingsPicker :model-value="settings[item.id] ?? { duration: 4, resolution: '480p' }"
          @update:model-value="settings[item.id] = $event" />
        <button type="button" class="generate" :disabled="disabled || !!submitting" @click="generate(item)">确认生成{{ settings[item.id]?.duration ?? 4 }}秒视频 · 可能消耗额度</button>
      </template>
      <button v-if="item.status === 'succeeded' && item.assetId" type="button" class="append-generated-video"
        :disabled="disabled || existingIds.includes(item.assetId)" @click="emit('append', { id: item.id, assetId: item.assetId })">
        {{ existingIds.includes(item.assetId) ? '素材已在当前项目' : '追加到当前视频轨末尾' }}
      </button>
      <button v-if="item.status === 'succeeded' && item.assetId" type="button" class="revise-generated-video"
        :disabled="disabled || !!submitting" @click="emit('revise', { id: item.id, prompt: item.prompt, ratio: item.ratio, firstFrameAssetId: item.firstFrameAssetId ?? null })">基于此方案修改</button>
    </article>
  </section>
</template>

<style scoped>
.editor-generations {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid #e5edf4;
  font-size: 12px;
  color: #334b60;
}
header, .heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.heading span { font-size: 11px; color: #668298; }
article {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid #dfeaf2;
  border-radius: 10px;
  background: #f8fbfd;
}
button {
  border: 1px solid #b9e2ee;
  background: #fff;
  color: #148baa;
  border-radius: 6px;
  padding: 6px 9px;
  cursor: pointer;
  font: inherit;
}
button:disabled { opacity: .5; cursor: default; }
.hint { color: #8295a7; line-height: 1.8; }
.error { color: #c55252; line-height: 1.7; overflow-wrap: anywhere; }
details { margin: 10px 0; }
summary { cursor: pointer; color: #6d879b; }
details p { white-space: pre-wrap; line-height: 1.8; }
.preview-generated-video { display: block; width: 100%; padding: 0; overflow: hidden; margin-bottom: 10px; }
.preview-generated-video span { display: block; padding: 6px; }
.generate, .append-generated-video, .revise-generated-video { width: 100%; line-height: 1.6; }
.revise-generated-video { margin-top: 8px; background: #eef8fc; }
.generation-first-frame { margin: 10px 0; }
.generation-first-frame img { width: 100%; max-height: 160px; object-fit: contain; border-radius: 6px; background: #eaf2f6; }
.generation-first-frame figcaption { margin-top: 4px; color: #8295a7; font-size: 11px; line-height: 1.7; }
</style>
