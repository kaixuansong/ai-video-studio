import { onBeforeUnmount, ref, shallowRef } from 'vue'
import type { Subtitle } from '@/shared/api/editorProjects'

export type SubtitleDragMode = 'move' | 'start' | 'end'
type Range = { start: number; end: number }
type Options = {
  canStart: () => boolean
  getTimeline: () => HTMLElement | null
  getDuration: () => number // 时间线显示范围，含成片尾部可编辑的空白。
  // 页面提供成片时间上的目标；自身字幕不在目标中，手势模块不查工程数据。
  getSnapTargets: (id: string) => number[]
  // 选中字幕、暂停播放；返回最新正式数据，不在这里写撤销历史。
  prepare: (id: string) => Subtitle
  commit: (id: string, range: Range) => void
}

// 只负责字幕时间范围的手势，不负责视频排序，也不直接修改工程。
export function useSubtitleDrag(options: Options) {
  const isPending = ref(false)
  const draft = shallowRef<(Range & { id: string }) | null>(null)
  const snapTime = ref<number | null>(null)
  let cancelDrag: (() => void) | null = null
  let ignoreClick = false

  function start(event: PointerEvent, id: string, mode: SubtitleDragMode) {
    if (!options.canStart() || isPending.value || event.button !== 0 || !event.isPrimary) return
    const element = event.currentTarget as HTMLElement
    const width = options.getTimeline()?.getBoundingClientRect().width ?? 0
    const duration = options.getDuration()
    if (width <= 0 || duration <= 0) return

    const { pointerId, clientX: startX } = event
    element.setPointerCapture(pointerId)
    const original = options.prepare(id)
    const originalRange = { start: original.start, end: original.end }
    // 目标和比例都在准备完成后固定；6px换成秒，面板宽度改变也保持相同手感。
    const targets = options.getSnapTargets(id)
    const threshold = 6 / width * duration
    // 例如2 - 1.94会略大于0.06，不能把恰好6px的目标拒绝掉。
    const tolerance = Number.EPSILON * Math.max(1, duration) * 4
    // 已有极短字幕仍可操作，不因为开始拖动就擅自拉长。
    const minimum = Math.min(0.1, original.end - original.start, duration - original.start)
    let active = false
    ignoreClick = false
    isPending.value = true
    cancelDrag = cleanup

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      const deltaX = pointer.clientX - startX
      // 普通点击、轻微抖动不当作编辑。
      if (!active && Math.abs(deltaX) < 5) return
      active = true
      ignoreClick = true
      pointer.preventDefault()

      // 固定按下时的轴长和宽度，始终从原范围计算，不累加每次move的误差。
      const seconds = deltaX / width * duration
      const range = { ...originalRange }
      snapTime.value = null
      if (seconds !== 0) {
        if (mode === 'move') {
          // 限制在显示轴内，可进入成片结尾后的空白；松手后由字幕终点延长成片。
          const delta = Math.max(-range.start, Math.min(Math.max(0, duration - range.end), seconds))
          range.start += delta
          range.end += delta
        } else if (mode === 'start') {
          range.start = Math.max(0, Math.min(Math.min(range.end, duration) - minimum, range.start + seconds))
        } else {
          // 超长字幕的手柄在可见片尾，从这个可见位置往回裁，不从屏幕外的end起算。
          range.end = Math.max(range.start + minimum, Math.min(duration, Math.min(range.end, duration) + seconds))
        }

        // 先算自由拖动的合法范围，再找允许的吸附修正；不能吸附后再裁边界，
        // 否则辅助线可能声称已对齐，实际字幕却没落在目标上。
        const lower = mode === 'end' ? range.start + minimum - range.end : -range.start
        const upper = mode === 'move'
          ? Math.max(duration, originalRange.end) - range.end
          : mode === 'start' ? Math.min(range.end, duration) - minimum - range.start : duration - range.end
        const edges = mode === 'move' ? [range.start, range.end] : [range[mode]]
        let nearest: { time: number; delta: number } | null = null
        for (const time of targets) {
          for (const edge of edges) {
            const delta = time - edge
            if (delta < lower - tolerance || delta > upper + tolerance || Math.abs(delta) > threshold + tolerance) continue
            // targets按时间升序；相同距离保留第一个，避免候选之间来回跳。
            if (nearest === null || Math.abs(delta) < Math.abs(nearest.delta) - tolerance) nearest = { time, delta }
          }
        }
        if (nearest) {
          if (mode === 'move') {
            range.start += nearest.delta
            range.end += nearest.delta // 同一位移作用于两端，不拉长或缩短字幕。
          } else range[mode] = nearest.time
          snapTime.value = nearest.time
        }
      }
      draft.value = { id, ...range }
    }

    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      move(pointer) // 使用松手的最终坐标，不遗漏最后一段位移。
      const range = draft.value
      cleanup() // 先解锁，再进入编辑器的统一提交入口。
      if (range && (range.start !== originalRange.start || range.end !== originalRange.end)) {
        options.commit(id, { start: range.start, end: range.end })
      }
    }

    function cancelPointer(pointer: PointerEvent) {
      if (pointer.pointerId === pointerId) cleanup()
    }
    function keydown(key: KeyboardEvent) {
      if (key.key === 'Escape') { key.preventDefault(); cleanup() }
    }
    function cleanup() {
      cancelDrag = null
      isPending.value = false
      draft.value = null
      snapTime.value = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancelPointer)
      element.removeEventListener('lostpointercapture', cancelPointer)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', cleanup)
      window.removeEventListener('resize', cleanup)
      window.removeEventListener('scroll', cleanup, true)
      // 先移除监听再释放，避免lostpointercapture把刚提交的修改当成取消。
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

  // 拖动结束后的合成click不再额外触发字幕选择。
  function consumeClick() {
    if (isPending.value) return true
    const ignored = ignoreClick
    ignoreClick = false
    return ignored
  }
  function cancel() { cancelDrag?.() }
  onBeforeUnmount(cancel)
  return { start, cancel, consumeClick, isPending, draft, snapTime }
}
