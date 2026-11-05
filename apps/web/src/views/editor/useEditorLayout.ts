import { computed, onBeforeUnmount, ref } from 'vue'

type Edge = 'left' | 'right' | 'bottom'
type Sizes = { left: number; right: number; bottom: number }
const defaults: Sizes = { left: 300, right: 300, bottom: 270 }
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

// 尺寸限制是布局规则：侧栏不能挤没播放器，时间线不能占满工作区。
export function constrainPanels(sizes: Sizes, width: number, height: number): Sizes {
  const usable = Math.max(1200, width) - 36
  const right = clamp(sizes.right, 260, Math.min(480, usable - 240 - 360))
  return {
    left: clamp(sizes.left, 240, Math.min(480, usable - right - 360)),
    right,
    bottom: clamp(sizes.bottom, 190, Math.max(190, height - 338)),
  }
}

export function useEditorLayout(canStart: () => boolean) {
  // 编辑器铺满视口，窗口尺寸就是布局边界，不需要再观察同一个根元素。
  const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
  const sizes = ref(constrainPanels(defaults, viewport.value.width, viewport.value.height))
  const isResizing = ref(false)
  let cancelResize: (() => void) | null = null

  const workspaceStyle = computed(() => ({
    gridTemplateColumns: `${sizes.value.left}px 6px minmax(0, 1fr) 6px ${sizes.value.right}px`,
  }))
  const timelineStyle = computed(() => ({ flexBasis: `${sizes.value.bottom}px` }))

  function start(event: PointerEvent, edge: Edge) {
    if (event.button !== 0 || !event.isPrimary || isResizing.value || !canStart()) return
    const target = event.currentTarget as HTMLElement
    const { pointerId, clientX, clientY } = event
    const before = { ...sizes.value }
    event.preventDefault()
    event.stopPropagation()
    target.setPointerCapture(pointerId)
    isResizing.value = true

    // 本次事件处理闭包直接使用按下时的数据，不必每次再查drag是否存在。
    function move(nextEvent: PointerEvent) {
      if (nextEvent.pointerId !== pointerId) return
      const next = { ...before }
      if (edge === 'left') next.left += nextEvent.clientX - clientX
      if (edge === 'right') {
        const maxRight = Math.max(1200, viewport.value.width) - 36 - before.left - 360
        next.right = Math.min(before.right - nextEvent.clientX + clientX, maxRight)
      }
      if (edge === 'bottom') next.bottom -= nextEvent.clientY - clientY
      sizes.value = constrainPanels(next, viewport.value.width, viewport.value.height)
      nextEvent.preventDefault()
    }
    function finish(restore = false) {
      if (restore) sizes.value = before
      isResizing.value = false
      cancelResize = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', cancel)
      target.removeEventListener('lostpointercapture', end)
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
    }
    function end(endEvent: PointerEvent) {
      if (endEvent.pointerId !== pointerId) return
      if (endEvent.type === 'pointerup') move(endEvent)
      finish(endEvent.type !== 'pointerup')
    }
    function keydown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault()
        finish(true)
      }
    }
    const cancel = () => finish(true)
    cancelResize = cancel
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', cancel)
    target.addEventListener('lostpointercapture', end)
  }

  function reset(edge: Edge) {
    if (isResizing.value || !canStart()) return
    sizes.value = constrainPanels(
      { ...sizes.value, [edge]: defaults[edge] },
      viewport.value.width,
      viewport.value.height,
    )
  }

  function resize() {
    cancelResize?.()
    viewport.value = { width: window.innerWidth, height: window.innerHeight }
    sizes.value = constrainPanels(sizes.value, viewport.value.width, viewport.value.height)
  }
  window.addEventListener('resize', resize)
  onBeforeUnmount(() => {
    cancelResize?.()
    window.removeEventListener('resize', resize)
  })

  return { sizes, isResizing, workspaceStyle, timelineStyle, start, reset }
}
