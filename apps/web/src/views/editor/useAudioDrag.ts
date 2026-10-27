import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { audioClipEnd, type AudioClip } from '@/shared/api/editorProjects'

type Options = {
  canStart: () => boolean
  getTimeline: () => HTMLElement | null
  getDuration: () => number
  getClips: () => AudioClip[]
  prepare: (id: string) => AudioClip
  commit: (clip: AudioClip) => void
}

// 音频与字幕不同：左侧裁剪同时改变素材入点和成片位置，右侧裁剪只改素材出点。
export function useAudioDrag(options: Options) {
  const draft = shallowRef<AudioClip | null>(null)
  const isPending = ref(false)
  let cleanupDrag: (() => void) | null = null
  let ignoreClick = false

  function start(event: PointerEvent, mode: 'move' | 'start' | 'end', id: string) {
    if (!options.canStart() || event.button !== 0 || !event.isPrimary) return
    const element = event.currentTarget as HTMLElement
    const width = options.getTimeline()?.getBoundingClientRect().width ?? 0
    const axis = options.getDuration()
    if (width <= 0 || axis <= 0) return
    const original = options.prepare(id)
    // 按下时固定左右邻居。拖动只在两邻居之间调整，不推挤、不跨越其他音频。
    const sorted = [...options.getClips()].sort((a, b) => a.start - b.start)
    const index = sorted.findIndex(a => a.id === id)
    const previousEnd = index > 0 ? audioClipEnd(sorted[index - 1]!) : 0
    const nextStart = sorted[index + 1]?.start ?? Infinity
    const length = original.sourceEnd - original.sourceStart
    const { pointerId, clientX } = event
    const minimum = Math.min(0.1, original.sourceEnd - original.sourceStart)
    element.setPointerCapture(pointerId)
    isPending.value = true
    ignoreClick = false
    cleanupDrag = cleanup

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      const pixels = pointer.clientX - clientX
      if (!draft.value && Math.abs(pixels) < 5) return
      pointer.preventDefault()
      ignoreClick = true
      const seconds = pixels / width * axis
      const next = { ...original }
      if (mode === 'move') {
        next.start = Math.max(previousEnd, Math.min(720000, nextStart - length, original.start + seconds))
      } else if (mode === 'start') {
        const delta = Math.max(previousEnd - original.start, -original.sourceStart,
          Math.min(original.sourceEnd - original.sourceStart - minimum, seconds))
        next.start += delta
        next.sourceStart += delta // 出点不变，所以片段的成片终点保持不动。
      } else {
        next.sourceEnd = Math.max(original.sourceStart + minimum,
          Math.min(original.duration, original.sourceStart + nextStart - original.start, original.sourceEnd + seconds))
      }
      draft.value = next
    }
    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      move(pointer)
      const next = draft.value
      cleanup()
      if (next && (next.start !== original.start || next.sourceStart !== original.sourceStart ||
        next.sourceEnd !== original.sourceEnd)) options.commit(next)
    }
    function cancelPointer(pointer: PointerEvent) {
      if (pointer.pointerId === pointerId) cleanup()
    }
    function keydown(key: KeyboardEvent) {
      if (key.key === 'Escape') { key.preventDefault(); cleanup() }
    }
    function cleanup() {
      cleanupDrag = null
      isPending.value = false
      draft.value = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancelPointer)
      element.removeEventListener('lostpointercapture', cancelPointer)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', cleanup)
      window.removeEventListener('resize', cleanup)
      window.removeEventListener('scroll', cleanup, true)
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancelPointer)
    element.addEventListener('lostpointercapture', cancelPointer)
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', cleanup)
    window.addEventListener('resize', cleanup)
    window.addEventListener('scroll', cleanup, true)
  }
  function cancel() { cleanupDrag?.() }
  function consumeClick() {
    const consumed = isPending.value || ignoreClick
    ignoreClick = false
    return consumed
  }
  onBeforeUnmount(cancel)
  return { start, cancel, consumeClick, draft, isPending }
}
