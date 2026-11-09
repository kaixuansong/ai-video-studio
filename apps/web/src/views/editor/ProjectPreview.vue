<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ProjectSnapshot, Subtitle, SubtitlePosition } from '@/shared/api/editorProjects'
import { createProjectPreview } from './createProjectPreview'
import PreviewViewport from './PreviewViewport.vue'
import type { PreviewResources } from './previewResources'
import EditorIcon from './EditorIcon.vue'
import SubtitlePositionOverlay from './SubtitlePositionOverlay.vue'
import { PREVIEW_SIZE } from './createPreviewStage'

const props = defineProps<{ snapshot: ProjectSnapshot; start: number; autoplay?: boolean; temporary?: boolean; resources?: PreviewResources; subtitles?: Subtitle[]; silentPreparing?: boolean;
  editableSubtitles?: Subtitle[]; selectedSubtitleId?: string | null; subtitleEditingDisabled?: boolean }>()
const emit = defineEmits<{ retry: []; 'stop-range': []; 'finish-range': []; time: [value: number]; status: [value: { ready: boolean; playing: boolean; seeking: boolean; preparing: boolean }];
  'select-subtitle': [id: string]; 'subtitle-position-draft': [value: { id: string; position: SubtitlePosition } | null];
  'move-subtitle': [id: string, position: SubtitlePosition] }>()
const host = ref<HTMLElement | null>(null)
const time = ref(props.start), duration = ref(0)
const preparing = ref(true), playing = ref(false), seeking = ref(false), error = ref('')
const controller = new AbortController()
let session: Awaited<ReturnType<typeof createProjectPreview>> | null = null
let latestSeek = props.start
let pendingSubtitles: Subtitle[] | undefined
let stopped = false
// 仅向父页面报告运行态：父页面据此把Space、时间线定位路由到当前播放器。
watch([preparing, playing, seeking, error], () => emit('status', {
  ready: !preparing.value && !error.value, playing: playing.value, seeking: seeking.value, preparing: preparing.value,
}), { immediate: true })

function dispose() {
  stopped = true
  controller.abort()
  session?.destroy()
  session = null
}
onMounted(async () => {
  const signal = controller.signal
  try {
    session = await createProjectPreview(host.value!, props.snapshot, signal,
      value => {
        if (stopped || preparing.value || seeking.value) return
        time.value = value
        emit('time', value)
      }, () => {
        const finished = playing.value && time.value >= duration.value - .05
        playing.value = false
        if (!stopped && props.temporary && finished) emit('finish-range')
      }, { resources: props.resources, start: props.start,
        onError: reason => { error.value = reason instanceof Error ? reason.message : '素材准备失败'; dispose() } })
    signal.throwIfAborted()
    duration.value = session.plan.duration
    if (props.subtitles) await session.updateSubtitles(props.subtitles, props.start)
    signal.throwIfAborted()
    // 首次定位到编辑器原播放头；切换模式只准备画面，不自动播放。
    time.value = Math.max(0, Math.min(props.start, duration.value))
    // 保留片尾播放头，但取最后一个有效微秒，避免片尾落在所有素材之外。
    await session.seek(time.value)
    signal.throwIfAborted()
    emit('time', time.value)
    if (props.autoplay) toggle()
  } catch (reason) {
    if (!signal.aborted) {
      error.value = reason instanceof Error ? reason.message : '成片预览准备失败'
      dispose()
    }
  } finally { preparing.value = false }
})
async function toggle() {
  if (playing.value) { pause(); return }
  const start = time.value >= duration.value - .04 ? 0 : time.value
  // 长工程片尾只保留尾部窗口；重播前先准备起点，不能对着已释放的视频直接play。
  if (start !== time.value) await seek(start)
  if (stopped) return
  session!.canvas.play({ start: Math.round(start * 1e6), end: Math.round(duration.value * 1e6) })
  playing.value = true
}
function pause() {
  playing.value = false // 先清标记，手动暂停不能被当成区间播放结束。
  session?.canvas.pause()
}
async function seek(value: number) {
  latestSeek = Math.max(0, Math.min(duration.value, value))
  time.value = latestSeek
  emit('time', latestSeek)
  if (seeking.value) return
  playing.value = false
  seeking.value = true
  try {
    // 拖动只保留最新目标。库的previewFrame不并发，旧定位完成后再处理最后一个目标。
    let target: number
    do {
      target = latestSeek
      if (pendingSubtitles) {
        const items = pendingSubtitles
        pendingSubtitles = undefined
        await session!.updateSubtitles(items, target)
      }
      await session!.seek(target)
    } while (!stopped && (target !== latestSeek || pendingSubtitles))
  } catch (reason) {
    if (!stopped) { error.value = reason instanceof Error ? reason.message : '定位失败'; dispose() }
  } finally { seeking.value = false }
}
watch(() => props.subtitles, items => {
  if (!session || preparing.value || stopped || !items) return
  pendingSubtitles = items
  // 暂停时没有播放tick，主动重画当前帧。连续草稿仍复用同一串行seek入口。
  if (!playing.value) void seek(time.value)
})
onBeforeUnmount(dispose)
defineExpose({ toggle, pause, seek })
</script>

<template>
  <section class="project-preview-inline">
    <!-- 画面占满剩余高度；状态只叠在画面上，不再挤出一排说明。 -->
    <div class="canvas-surface">
      <PreviewViewport :ratio="16 / 9">
        <div ref="host" class="project-canvas-host"></div>
        <!-- 片尾保留的是最后一个有效帧，命中框也使用相同时间，才能继续选中画面里的字幕。 -->
        <SubtitlePositionOverlay v-if="editableSubtitles?.length" :subtitles="editableSubtitles" :time="Math.min(time, Math.max(0, duration - .000001))"
          :width="PREVIEW_SIZE.width" :height="PREVIEW_SIZE.height" :selected-id="selectedSubtitleId"
          :disabled="subtitleEditingDisabled || preparing || !!error || playing"
          @select="$emit('select-subtitle', $event)" @draft="$emit('subtitle-position-draft', $event)"
          @commit="(id, position) => $emit('move-subtitle', id, position)" />
      </PreviewViewport>
      <div v-if="temporary" class="preview-range-bar">
        <span>区间预览 · 未提交</span>
        <button type="button" class="stop-range-preview" @click="$emit('stop-range')">返回成片</button>
      </div>
      <div v-if="(preparing && !silentPreparing) || error" class="preview-notice" :class="{ 'preview-error': !!error }">
        <template v-if="error"><p>{{ error }}</p><span>工程已保留，仍可编辑和保存</span><button type="button" class="retry-preview" @click="$emit('retry')">重新准备</button></template>
        <template v-else><i></i><p>正在准备预览</p></template>
      </div>
    </div>
    <div class="preview-controls">
      <button type="button" class="canvas-play" :disabled="preparing || !!error || seeking" :title="playing ? '暂停 · Space' : '播放 · Space'" @click="toggle">
        <EditorIcon :name="playing ? 'pause' : 'play'" />
      </button>
      <span class="canvas-time">{{ time.toFixed(2) }} <span>/ {{ duration.toFixed(2) }} 秒</span></span>
      <input class="canvas-seek" type="range" min="0" :max="Math.max(0, duration - .04)" step=".01" :value="time"
        :style="{ '--seek-progress': (duration ? time / duration * 100 : 0) + '%' }" title="定位成片画面"
        :disabled="preparing || !!error" @input="seek(Number(($event.target as HTMLInputElement).value))">
      <div class="preview-control-meta">
        <kbd class="preview-shortcut" title="空格键播放 / 暂停">Space</kbd>
        <span class="preview-fit" title="完整等比显示，不裁切画面。支持原工程容量；导出仍为30秒短工程范围。">16:9 · 适应</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.project-preview-inline { display: flex; flex-direction: column; flex: 1; width: 100%; min-height: 0; color: #263b4d; }
.canvas-surface { position: relative; display: flex; flex: 1; min-height: 0; padding: 10px 12px; background: radial-gradient(ellipse at center, #e2e7ed, #eff2f6 80%); }
.project-canvas-host { width: 100%; height: 100%; overflow: hidden; }
.preview-controls { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); grid-template-rows: 18px 30px; align-content: center; align-items: center; column-gap: 14px; flex-shrink: 0; height: var(--preview-controls-height, 64px); padding: 0 14px; background: #fff; border-top: 1px solid #e5eaf0; }
button { cursor: pointer; font: inherit; }
.canvas-play { grid-column: 2; grid-row: 2; justify-self: center; display: grid; place-items: center; width: 32px; height: 30px; padding: 0; border: 0; border-radius: 7px; background: #e9f7fa; color: #148da8; }
.canvas-play:hover:not(:disabled) { background: #d7eff5; }
.canvas-play .editor-icon { width: 15px; height: 15px; }
button:disabled { opacity: .45; cursor: default; }
.canvas-time { grid-column: 1; grid-row: 2; justify-self: start; font-size: 11px; color: #344b60; font-variant-numeric: tabular-nums; white-space: nowrap; }
.canvas-time > span { color: #93a0ae; margin-left: 3px; }
.canvas-seek { grid-column: 1 / -1; grid-row: 1; width: 100%; min-width: 0; height: 18px; margin: 0; appearance: none; cursor: pointer; background: linear-gradient(to right, #19a5bd 0 var(--seek-progress), #e2e8ef var(--seek-progress) 100%) center / 100% 4px no-repeat; }
.preview-control-meta { grid-column: 3; grid-row: 2; justify-self: end; display: flex; align-items: center; gap: 12px; }
.canvas-seek::-webkit-slider-thumb { appearance: none; width: 10px; height: 10px; border: 2px solid #fff; border-radius: 50%; background: #19a5bd; box-shadow: 0 0 0 1px #19a5bd; }
.canvas-seek::-moz-range-thumb { width: 7px; height: 7px; border: 2px solid #fff; border-radius: 50%; background: #19a5bd; box-shadow: 0 0 0 1px #19a5bd; }
.canvas-seek:disabled { opacity: .4; cursor: default; }
.canvas-seek:focus-visible, button:focus-visible { outline: 2px solid #65bfd1; outline-offset: 4px; }
.preview-shortcut { flex-shrink: 0; padding: 2px 5px; border: 1px solid #e4e9ee; border-radius: 4px; color: #96a3af; background: #fafbfd; font-family: inherit; font-size: 10px; }
.preview-fit { flex-shrink: 0; font-size: 10px; color: #7e8f9e; white-space: nowrap; }
.preview-range-bar { position: absolute; top: 16px; left: 18px; right: 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; pointer-events: none; }
.preview-range-bar > span, .stop-range-preview { padding: 6px 10px; border: 1px solid #ffffff4d; border-radius: 6px; color: #fff; background: #263b50c9; font-size: 11px; }
.stop-range-preview { pointer-events: auto; }
.preview-notice { position: absolute; inset: 0; z-index: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 24px; color: #8293a4; background: #eff2f6; text-align: center; font-size: 12px; }
.preview-notice p { margin: 0; max-width: 440px; line-height: 1.7; overflow-wrap: anywhere; }
.preview-notice > i { width: 8px; height: 8px; border-radius: 50%; background: #23abc2; box-shadow: 0 0 0 5px #23abc21a; }
.preview-notice > span { color: #8a9bab; font-size: 11px; }
.preview-error { color: #bf5862; }
.retry-preview { padding: 6px 12px; border: 1px solid #d2e4eb; border-radius: 6px; background: #fff; color: #258ba2; }
@media (max-width: 1360px) { .preview-controls { gap: 9px; padding: 0 10px; } .preview-shortcut { display: none; } }
</style>
