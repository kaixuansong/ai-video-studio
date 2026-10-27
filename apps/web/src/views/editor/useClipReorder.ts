// 为什么单独建这个文件？因为它只负责“鼠标怎么拖、目标在哪、什么时候结束”，
// 不负责修改正式片段或维护撤销。这样不会把第二套指针监听全部塞进页面。
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { ProjectClip } from './projectTimeline'

type Options = {
  canStart: () => boolean
  getClips: () => readonly ProjectClip[]
  getDuration: () => number
  getTimeline: () => HTMLElement | null
  getRevision: () => number
  prepare: (id: string) => void
  onActivate: () => void
  commit: (id: string, targetIndex: number) => void
}

type ReorderDrag = {
  clipId: string
  pointerId: number
  element: HTMLElement
  startX: number
  width: number
  axisDuration: number
  revision: number
  fromIndex: number
  targetIndex: number
  active: boolean

  // 固定按下时的布局，移动时不改变判断依据。
  layout: ProjectClip[]
}

export function useClipReorder(options: Options) {
  const drag = shallowRef<ReorderDrag | null>(null)
  const error = ref('')

  // 包括“已经按下，但还没超过拖动阈值”的阶段。
  const isPending = computed(() => drag.value !== null)

  const draggedClipId = computed(() =>
    drag.value?.active ? drag.value.clipId : null,
  )

  const markerPercent = computed<number | null>(() => {
    const item = drag.value

    if (!item?.active || item.targetIndex === item.fromIndex) {
      return null
    }

    const remaining = item.layout.filter(
      clip => clip.id !== item.clipId,
    )

    const next = remaining[item.targetIndex]
    const last = remaining[remaining.length - 1]
    const duration = item.axisDuration

    if (!last || duration <= 0) return null

    // 插到下一片段前；没有下一片段，就插到最后。
    const position = next ? next.projectStart : last.projectEnd

    return position / duration * 100
  })

  function start(event: PointerEvent, clipId: string) {
    if (
      drag.value ||
      !options.canStart() ||
      event.button !== 0 ||
      !event.isPrimary ||
      !(event.currentTarget instanceof HTMLElement)
    ) {
      return
    }

    const timeline = options.getTimeline()
    const width = timeline?.getBoundingClientRect().width ?? 0

    const layout = options.getClips().map(clip => ({ ...clip }))
    const fromIndex = layout.findIndex(clip => clip.id === clipId)

    if (width <= 0 || layout.length < 2 || fromIndex < 0) return

    const element = event.currentTarget
    error.value = ''

    try {
      // 鼠标移出片段后，仍能继续接收这个指针的事件。
      element.setPointerCapture(event.pointerId)
    } catch {
      error.value = '未能开始排序，请重新按住片段'
      return
    }

    // 先选中并暂停，再进入排序状态。
    options.prepare(clipId)

    drag.value = {
      clipId,
      pointerId: event.pointerId,
      element,
      startX: event.clientX,
      width,
      axisDuration: options.getDuration(),
      revision: options.getRevision(),
      fromIndex,
      targetIndex: fromIndex,
      active: false,
      layout,
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancelPointer)
    element.addEventListener('lostpointercapture', cancelPointer)

    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    window.addEventListener('scroll', cancel, true)
  }

  function move(event: PointerEvent) {
    const item = drag.value

    // 其他鼠标/触摸指针不能接管本次操作。
    if (!item || event.pointerId !== item.pointerId) return

    if (options.getRevision() !== item.revision) {
      cancel()
      return
    }

    const deltaX = event.clientX - item.startX

    // 小幅移动仍按普通点击处理。
    if (!item.active && Math.abs(deltaX) < 5) return

    event.preventDefault()

    const clip = item.layout[item.fromIndex]!
    const duration = item.axisDuration

    // 原片段中心 + 鼠标位移对应的时间。
    // 不能直接把鼠标位置当作片段中心，否则抓住边缘就会突然换位。
    const center =
      (clip.projectStart + clip.projectEnd) / 2 +
      deltaX / item.width * duration

    const remaining = item.layout.filter(
      clip => clip.id !== item.clipId,
    )

    // 当前中心跨过几个其他片段的中心，就插到第几个位置。
    const targetIndex = remaining.filter(
      other =>
        center >= (other.projectStart + other.projectEnd) / 2,
    ).length

    drag.value = {
      ...item,
      active: true,
      targetIndex,
    }

    if (!item.active) {
      options.onActivate()
    }
  }

  function finish(event: PointerEvent) {
    if (!drag.value || event.pointerId !== drag.value.pointerId) {
      return
    }

    // 使用松手时的最终位置，避免漏掉最后一次位移。
    move(event)

    const item = drag.value

    // 先结束手势，再提交，避免被自己的互斥检查拦住。
    cancel()

    if (
      item?.active &&
      item.targetIndex !== item.fromIndex &&
      options.getRevision() === item.revision
    ) {
      options.commit(item.clipId, item.targetIndex)
    }
  }

  function cancelPointer(event: PointerEvent) {
    if (event.pointerId === drag.value?.pointerId) {
      cancel()
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
  }

  function cancel() {
    const item = drag.value
    error.value = ''

    // 先清状态和监听，再释放捕获。
    // 否则释放时产生的lostpointercapture可能重复处理。
    drag.value = null

    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', cancelPointer)

    window.removeEventListener('keydown', keydown)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('resize', cancel)
    window.removeEventListener('scroll', cancel, true)

    if (item) {
      item.element.removeEventListener(
        'lostpointercapture',
        cancelPointer,
      )

      if (item.element.hasPointerCapture(item.pointerId)) {
        item.element.releasePointerCapture(item.pointerId)
      }
    }
  }

  onBeforeUnmount(cancel)

  return {
    start,
    cancel,
    isPending,
    draggedClipId,
    markerPercent,
    error,
  }
}
