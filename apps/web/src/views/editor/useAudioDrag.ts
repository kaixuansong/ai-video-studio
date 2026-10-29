import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { audioClipEnd, type AudioClip } from '@/shared/api/editorProjects'

type Options = {
  canStart: () => boolean
  getTimeline: () => HTMLElement | null
  getScrollContainer: () => HTMLElement | null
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
    const scrollContainer = options.getScrollContainer()
    const width = options.getTimeline()?.getBoundingClientRect().width ?? 0
    const axis = options.getDuration()
    if (!scrollContainer || width <= 0 || axis <= 0) return
    const viewport = scrollContainer // 入口确认后，内部手势闭包直接使用确定存在的滚动容器。
    const original = options.prepare(id)
    const initialScroll = viewport.scrollLeft
    let pointerX = event.clientX, pointerY = event.clientY
    let frameId: number | null = null
    let lastFrameTime = 0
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

    function updateDraft() {
      if (!ignoreClick) return // 未超过5px拖拽阈值时，滚动不能把一次点击变成编辑。
      // 鼠标停在边缘时clientX不变，但内容仍在滚动；两种位移必须一起计入。
      // 固定按下时整条时间轴的宽度/时长，不使用可见窗口宽度换算秒数。
      const pixels = pointerX - clientX + viewport.scrollLeft - initialScroll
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
    function edgeSpeed() {
      // 只在可见时间线的左右40px区域滚动；离开垂直范围立即停止。
      // 草稿提示可能改变可见区位置，边缘按当前视口测量；时间换算比例仍固定。
      const view = viewport.getBoundingClientRect()
      if (!ignoreClick || viewport.clientWidth <= 0 || pointerY < view.top || pointerY > view.bottom) return 0
      const edge = Math.min(40, view.width / 2)
      if (pointerX < view.left + edge) return -600 * Math.min(1, (view.left + edge - pointerX) / edge)
      if (pointerX > view.right - edge) return 600 * Math.min(1, (pointerX - view.right + edge) / edge)
      return 0
    }
    function scrollFrame(time: number) {
      frameId = null
      const speed = edgeSpeed()
      if (!speed) return
      const before = viewport.scrollLeft
      const maximum = viewport.scrollWidth - viewport.clientWidth
      if (speed < 0 ? before <= 0 : before >= maximum) return // 真实到头才停止RAF。
      // 速度以px/秒计算；限制掉帧后的单次跨度，避免恢复时突然跳很远。
      // 首帧时间戳可能不晚于请求时刻；0位移不代表到头，下一帧仍须继续。
      const elapsed = Math.max(0, Math.min(time - lastFrameTime, 50))
      lastFrameTime = time
      viewport.scrollLeft = Math.max(0, Math.min(maximum, before + speed * elapsed / 1000))
      updateDraft() // 即使鼠标完全不动，也要让草稿跟着滚动更新。
      frameId = requestAnimationFrame(scrollFrame)
    }
    function updateAutoScroll() {
      if (!edgeSpeed()) {
        if (frameId !== null) cancelAnimationFrame(frameId)
        frameId = null
      } else if (frameId === null) {
        lastFrameTime = performance.now()
        frameId = requestAnimationFrame(scrollFrame)
      }
    }
    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      pointerX = pointer.clientX
      pointerY = pointer.clientY
      if (!ignoreClick && Math.abs(pointerX - clientX) < 5) return
      pointer.preventDefault()
      ignoreClick = true
      updateDraft()
      updateAutoScroll()
    }
    function scroll(event: Event) {
      if (event.target !== viewport) { cleanup(); return }
      // 本时间线的自动/手动横向滚动不再取消手势；其他区域滚动仍取消。
      updateDraft()
      updateAutoScroll()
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
      if (frameId !== null) cancelAnimationFrame(frameId)
      frameId = null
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
      window.removeEventListener('scroll', scroll, true)
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancelPointer)
    element.addEventListener('lostpointercapture', cancelPointer)
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', cleanup)
    window.addEventListener('resize', cleanup)
    window.addEventListener('scroll', scroll, true)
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
