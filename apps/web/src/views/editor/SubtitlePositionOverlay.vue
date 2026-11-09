<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Subtitle, SubtitlePosition } from '@/shared/api/editorProjects'
import { createSubtitleLayout, type SubtitleBox } from './subtitleLayout'

const props = defineProps<{ subtitles: Subtitle[]; time: number; width: number; height: number;
  selectedId?: string | null; disabled?: boolean }>()
const emit = defineEmits<{ select: [id: string]; draft: [value: { id: string; position: SubtitlePosition } | null];
  commit: [id: string, position: SubtitlePosition] }>()
const root = ref<HTMLElement | null>(null)
const dragging = ref(false)
const context = document.createElement('canvas').getContext('2d')!
const layout = computed(() => createSubtitleLayout(props.subtitles, props.width, props.height, context))
const boxes = computed(() => layout.value(props.time))
let cancelDrag: (() => void) | null = null

function start(event: PointerEvent, box: SubtitleBox) {
  if (props.disabled || dragging.value || event.button !== 0 || !event.isPrimary) return
  const frame = root.value!.getBoundingClientRect()
  if (frame.width <= 0 || frame.height <= 0) return
  const element = event.currentTarget as HTMLButtonElement
  const { pointerId, clientX, clientY } = event
  const id = box.subtitle.id
  const original = { x: box.x / props.width, y: box.y / props.height }
  let position = { ...original }, moved = false
  emit('select', id)
  element.setPointerCapture(pointerId)
  dragging.value = true
  // 按下时就锁住其他编辑，但这里仍只是草稿，不写工程或撤销栈。
  emit('draft', { id, position })
  cancelDrag = cleanup

  function move(pointer: PointerEvent) {
    if (pointer.pointerId !== pointerId) return
    const dx = pointer.clientX - clientX, dy = pointer.clientY - clientY
    if (!moved && Math.hypot(dx, dy) < 5) return
    moved = true
    // 按下时固定画框和文字尺寸；黑边不参与换算，文字框不越出画面。
    position = {
      x: Math.max(0, Math.min(Math.max(0, 1 - box.width / props.width), original.x + dx / frame.width)),
      y: Math.max(0, Math.min(Math.max(0, 1 - box.height / props.height), original.y + dy / frame.height)),
    }
    emit('draft', { id, position })
  }
  function finish(pointer: PointerEvent) {
    if (pointer.pointerId !== pointerId) return
    cleanup()
    if (moved && (position.x !== original.x || position.y !== original.y)) emit('commit', id, position)
  }
  function cancelPointer(pointer: PointerEvent) { if (pointer.pointerId === pointerId) cleanup() }
  function keydown(key: KeyboardEvent) { if (key.key === 'Escape') cleanup() }
  function cleanup() {
    cancelDrag = null
    dragging.value = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('keydown', keydown)
    window.removeEventListener('blur', cleanup)
    window.removeEventListener('resize', cleanup)
    element.removeEventListener('lostpointercapture', cancelPointer)
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
    emit('draft', null)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', cancelPointer)
  window.addEventListener('keydown', keydown)
  window.addEventListener('blur', cleanup)
  window.addEventListener('resize', cleanup)
  element.addEventListener('lostpointercapture', cancelPointer)
}
onBeforeUnmount(() => cancelDrag?.())
</script>

<template>
  <!-- 文字仍只画在Canvas上；这里仅提供同尺寸的透明命中框。 -->
  <div ref="root" class="subtitle-position-overlay">
    <button v-for="box in boxes" :key="box.subtitle.id" type="button" class="subtitle-position-box"
      :class="{ selected: box.subtitle.id === selectedId, dragging }" title="拖动字幕位置"
      :disabled="disabled && !dragging"
      :style="{ left: box.x / width * 100 + '%', top: box.y / height * 100 + '%', width: box.width / width * 100 + '%', height: box.height / height * 100 + '%' }"
      @pointerdown.stop.prevent="start($event, box)" @click.stop></button>
  </div>
</template>

<style scoped>
.subtitle-position-overlay { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.subtitle-position-box { position: absolute; padding: 0; margin: 0; border: 0; border-radius: 2px; background: transparent; outline: 1px solid transparent; pointer-events: auto; cursor: move; touch-action: none; user-select: none; }
.subtitle-position-box:hover, .subtitle-position-box.selected { outline-color: #41c3df; }
.subtitle-position-box.dragging { cursor: grabbing; }
.subtitle-position-box:disabled { pointer-events: none; }
</style>
