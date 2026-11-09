<script setup lang="ts">
import { onMounted, ref, shallowRef, type Component } from 'vue'
import type { ProjectSnapshot, Subtitle, SubtitlePosition } from '@/shared/api/editorProjects'
import type { PreviewResources } from './previewResources'

defineProps<{ snapshot: ProjectSnapshot; start: number; autoplay?: boolean; temporary?: boolean; resources?: PreviewResources; subtitles?: Subtitle[]; silentPreparing?: boolean;
  editableSubtitles?: Subtitle[]; selectedSubtitleId?: string | null; subtitleEditingDisabled?: boolean }>()
const emit = defineEmits<{ retry: []; 'stop-range': []; 'finish-range': []; time: [value: number]; status: [value: { ready: boolean; playing: boolean; seeking: boolean; preparing: boolean }];
  'select-subtitle': [id: string]; 'subtitle-position-draft': [value: { id: string; position: SubtitlePosition } | null];
  'move-subtitle': [id: string, position: SubtitlePosition] }>()
const component = shallowRef<Component | null>(null)
const failed = ref(false)
const player = shallowRef<{ toggle: () => void; pause: () => void; seek: (time: number) => Promise<void> } | null>(null)
// 父页面只在收到ready状态后调用；加载失败时仍可退出，不增加第二套播放状态。
defineExpose({ toggle: () => player.value!.toggle(), pause: () => player.value?.pause(), seek: (time: number) => { void player.value!.seek(time) } })
// 主编辑器只引这个轻组件。有可预览内容、挂载本组件时才下载WebAV及三轨组装代码。
onMounted(async () => {
  try { component.value = (await import('./ProjectPreview.vue')).default }
  catch {
    failed.value = true
    emit('status', { ready: false, playing: false, seeking: false, preparing: false })
  }
})
</script>

<template>
  <component v-if="component" ref="player" :is="component" :snapshot="snapshot" :start="start" :autoplay="autoplay" :temporary="temporary" :resources="resources" :subtitles="subtitles" :silent-preparing="silentPreparing"
    :editable-subtitles="editableSubtitles" :selected-subtitle-id="selectedSubtitleId" :subtitle-editing-disabled="subtitleEditingDisabled"
    @select-subtitle="$emit('select-subtitle', $event)" @subtitle-position-draft="$emit('subtitle-position-draft', $event)"
    @move-subtitle="(id: string, position: SubtitlePosition) => $emit('move-subtitle', id, position)"
    @retry="$emit('retry')" @stop-range="$emit('stop-range')" @finish-range="$emit('finish-range')" @time="$emit('time', $event)" @status="$emit('status', $event)" />
  <div v-else class="preview-load-state">
    <template v-if="!silentPreparing || failed">
    <section>
      <h3>成片预览</h3>
      <p>{{ failed ? '预览模块加载失败，工程已保留，仍可编辑和保存。' : '正在加载预览功能，尚未开始播放……' }}</p>
      <button v-if="failed" type="button" class="retry-preview" @click="$emit('retry')">重新准备</button>
    </section>
    </template>
  </div>
</template>

<style scoped>
.preview-load-state { flex: 1; width: 100%; min-height: 0; display: grid; place-items: center; }
/* 子组件根节点也会继承本组件的scoped标记，不能用裸section误加播放器留白。 */
.preview-load-state > section { padding: 24px; color: #263b4d; }
h3 { margin: 0 0 16px; font-size: 17px; } p { font-size: 13px; line-height: 1.8; }
button { border: 1px solid #c8e2ec; border-radius: 6px; padding: 8px 12px; background: #f0f9fc; color: #187c95; cursor: pointer; }
</style>
