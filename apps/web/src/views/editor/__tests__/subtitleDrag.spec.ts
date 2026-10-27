import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { useSubtitleDrag, type SubtitleDragMode } from '../useSubtitleDrag'
import type { Subtitle } from '@/shared/api/editorProjects'

let page: VueWrapper | undefined
let drag: ReturnType<typeof useSubtitleDrag>
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })

async function pointer(target: EventTarget, type: string, x: number, id = 1, extra = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0, ...extra })
  Object.defineProperties(event, { pointerId: { value: id }, isPrimary: { value: true } })
  target.dispatchEvent(event)
  await flushPromises()
}
const original = (): Subtitle => ({ id: 's1', text: '字幕', start: 1, end: 3, fontSize: 36, color: '#ffffff' })
function open(subtitle = original(), duration = 8, width = 800, canStart = true, targets: number[] = []) {
  const commit = vi.fn<(id: string, range: { start: number; end: number }) => void>()
  const prepare = vi.fn<(id: string) => Subtitle>(() => subtitle)
  const getSnapTargets = vi.fn<(id: string) => number[]>(() => targets)
  const timeline = document.createElement('div')
  const rect = vi.spyOn(timeline, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect)
  page = mount(defineComponent({
    setup() {
      drag = useSubtitleDrag({ canStart: () => canStart, getTimeline: () => timeline,
        getDuration: () => duration, getSnapTargets, prepare, commit })
      return { drag: reactive(drag) }
    },
    template: `<div><button v-for="mode in ['move','start','end']" :class="mode" @pointerdown="drag.start($event,'s1',mode)"></button></div>`,
  }))
  const release = vi.fn<() => void>()
  for (const handle of page.findAll('button')) {
    let captured: number | null = null
    Object.defineProperties(handle.element, {
      setPointerCapture: { value: (id: number) => { captured = id } },
      hasPointerCapture: { value: (id: number) => captured === id },
      releasePointerCapture: { value: () => { captured = null; release() } },
    })
  }
  return { handle: (mode: SubtitleDragMode) => page!.get(`.${mode}`).element, commit, prepare, release, rect, getSnapTargets }
}

describe('字幕移动与边缘裁剪手势', () => {
  it.each([
    ['move', 2, 2, 4], ['move', 4, 2, 4], ['start', 2, 2, 3], ['end', 4, 1, 4],
  ] as const)('%s靠近%s秒吸附，主体保持时长、边缘只动一端，松手一次提交并清线', async (mode, target, start, end) => {
    const { handle, commit } = open(original(), 8, 800, true, [target])
    await pointer(handle(mode), 'pointerdown', 100)
    await pointer(window, 'pointermove', 196)
    expect(drag.draft.value!.start).toBeCloseTo(start)
    expect(drag.draft.value!.end).toBeCloseTo(end)
    expect(drag.snapTime.value).toBe(target)
    expect(commit).not.toHaveBeenCalled()
    await pointer(window, 'pointerup', 196)
    expect(commit).toHaveBeenCalledOnce()
    expect(commit.mock.calls[0]![1].start).toBeCloseTo(start)
    expect(commit.mock.calls[0]![1].end).toBeCloseTo(end)
    expect(drag.snapTime.value).toBeNull()
  })
  it.each([
    [800, 194, true], [800, 193, false], [400, 144, true], [400, 143, false],
  ] as const)('宽度%s、指针%s：用6px而非固定秒数决定吸附（%s）', async (width, x, snapped) => {
    const { handle } = open(original(), 8, width, true, [2])
    await pointer(handle('start'), 'pointerdown', 100)
    await pointer(window, 'pointermove', x)
    expect(drag.snapTime.value).toBe(snapped ? 2 : null)
  })
  it('每次基于自由位置计算：靠近可吸附，离开可脱离，返回原位不误提交', async () => {
    const { handle, commit } = open(original(), 8, 800, true, [2])
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 196)
    expect(drag.snapTime.value).toBe(2)
    await pointer(window, 'pointermove', 220)
    expect(drag.snapTime.value).toBeNull()
    expect(drag.draft.value).toEqual({ id: 's1', start: 2.2, end: 4.2 })
    await pointer(window, 'pointerup', 100)
    expect(commit).not.toHaveBeenCalled()
    expect(drag.snapTime.value).toBeNull()
  })
  it('两端竞争时选择最近的合法目标；等距时保持升序列表中的较早目标', async () => {
    const { handle, getSnapTargets } = open(original(), 8, 800, true, [2.03, 4.01])
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 200)
    expect(drag.snapTime.value).toBe(4.01)
    expect(drag.draft.value!.start).toBeCloseTo(2.01)
    expect(drag.draft.value!.end).toBeCloseTo(4.01)
    drag.cancel()
    getSnapTargets.mockReturnValue([2, 2.0625])
    await pointer(handle('start'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 203.125)
    expect(drag.snapTime.value).toBe(2)
  })
  it.each([
    ['move', 598, 6.02, 5.98, 7.98],
    ['start', 800, 2.94, 2.9, 3],
    ['end', -100, 1.06, 1, 1.1],
  ] as const)('%s不为吸附%s越过片尾或最短时长', async (mode, x, target, start, end) => {
    const { handle } = open(original(), 8, 800, true, [target])
    await pointer(handle(mode), 'pointerdown', 100)
    await pointer(window, 'pointermove', x)
    expect(drag.snapTime.value).toBeNull()
    expect(drag.draft.value!.start).toBeCloseTo(start)
    expect(drag.draft.value!.end).toBeCloseTo(end)
  })
  it('较近目标不合法时继续检查其他目标，而不是吸附后再裁掉', async () => {
    const { handle } = open(original(), 8, 800, true, [2.85, 2.92])
    await pointer(handle('start'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 800)
    expect(drag.snapTime.value).toBe(2.85)
    expect(drag.draft.value).toEqual({ id: 's1', start: 2.85, end: 3 })
  })
  it('按下后冻结目标/比例，普通点击不吸附；新手势读取最新目标', async () => {
    const { handle, getSnapTargets, rect, commit } = open(original(), 8, 800, true, [2])
    await pointer(handle('start'), 'pointerdown', 100)
    expect(getSnapTargets).toHaveBeenCalledExactlyOnceWith('s1')
    getSnapTargets.mockReturnValue([2.5])
    rect.mockReturnValue({ width: 1600 } as DOMRect)
    await pointer(window, 'pointermove', 196)
    expect(drag.snapTime.value).toBe(2)
    drag.cancel()
    await pointer(handle('start'), 'pointerdown', 100)
    await pointer(window, 'pointerup', 104)
    expect(drag.snapTime.value).toBeNull()
    expect(commit).not.toHaveBeenCalled()
    expect(getSnapTargets).toHaveBeenCalledTimes(2)
  })
  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'scroll', 'unmount', 'cancel'])(
    '吸附后%s会清除辅助线，不留下修改或旧事件', async reason => {
      const { handle, commit } = open(original(), 8, 800, true, [2])
      const element = handle('start')
      await pointer(element, 'pointerdown', 100)
      await pointer(window, 'pointermove', 196)
      expect(drag.snapTime.value).toBe(2)
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'lostpointercapture') await pointer(element, reason, 196)
      else if (reason === 'pointercancel') await pointer(window, reason, 196)
      else if (reason === 'unmount') { page!.unmount(); page = undefined }
      else if (reason === 'cancel') drag.cancel()
      else window.dispatchEvent(new Event(reason))
      await pointer(window, 'pointerup', 196)
      expect(drag.snapTime.value).toBeNull()
      expect(drag.draft.value).toBeNull()
      expect(commit).not.toHaveBeenCalled()
    },
  )
  it.each([
    ['move', 2, 4], ['start', 2, 3], ['end', 1, 4],
  ] as const)('%s按成片比例计算草稿，松手前不修改正式对象', async (mode, start, end) => {
    const saved = original()
    const { handle, commit, prepare, release } = open(saved)
    await pointer(handle(mode), 'pointerdown', 100)
    expect(prepare).toHaveBeenCalledExactlyOnceWith('s1')
    expect(drag.isPending.value).toBe(true)
    await pointer(window, 'pointermove', 150)
    await pointer(window, 'pointermove', 200)
    expect(drag.draft.value).toEqual({ id: 's1', start, end })
    expect(drag.consumeClick()).toBe(true) // 手势中其他click不能消耗拖后的抑制标记。
    expect(saved).toEqual(original())
    expect(commit).not.toHaveBeenCalled()
    await pointer(window, 'pointerup', 200)
    expect(commit).toHaveBeenCalledExactlyOnceWith('s1', { start, end })
    expect(drag.draft.value).toBeNull()
    expect(drag.isPending.value).toBe(false)
    expect(release).toHaveBeenCalledOnce()
    expect(drag.consumeClick()).toBe(true)
    expect(drag.consumeClick()).toBe(false)
  })
  it.each([
    ['move', -500, 0, 2], ['move', 1500, 6, 8],
    ['start', -500, 0, 3], ['start', 1500, 2.9, 3],
    ['end', -500, 1, 1.1], ['end', 1500, 1, 8],
  ] as const)('%s拖到%s时限制边界且不交叉', async (mode, x, start, end) => {
    const { handle, commit } = open()
    await pointer(handle(mode), 'pointerdown', 100)
    await pointer(window, 'pointerup', x)
    const range = commit.mock.calls[0]![1]
    expect(range.start).toBeCloseTo(start)
    expect(range.end).toBeCloseTo(end)
  })
  it('固定按下时的宽度；松手坐标也参与计算，不依赖最后一次move', async () => {
    const { handle, rect, commit } = open()
    await pointer(handle('move'), 'pointerdown', 100)
    rect.mockReturnValue({ width: 1600 } as DOMRect)
    await pointer(window, 'pointerup', 200)
    expect(commit).toHaveBeenCalledExactlyOnceWith('s1', { start: 2, end: 4 })
  })
  it('普通点击/小于5px的抖动不记历史，也不吞普通click', async () => {
    const { handle, commit } = open()
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 103)
    await pointer(window, 'pointerup', 104)
    expect(commit).not.toHaveBeenCalled()
    expect(drag.consumeClick()).toBe(false)
  })
  it('移出后回到原位不记历史，仍抑制拖后的合成click', async () => {
    const { handle, commit } = open()
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 200)
    await pointer(window, 'pointerup', 100)
    expect(commit).not.toHaveBeenCalled()
    expect(drag.consumeClick()).toBe(true)
  })
  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'scroll', 'unmount', 'cancel'])(
    '%s只丢草稿，释放捕获和监听，旧pointerup不提交', async reason => {
      const { handle, commit, release } = open()
      const element = handle('move')
      await pointer(element, 'pointerdown', 100)
      await pointer(window, 'pointermove', 200)
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'pointercancel') await pointer(window, reason, 200)
      else if (reason === 'lostpointercapture') await pointer(element, reason, 200)
      else if (reason === 'unmount') { page!.unmount(); page = undefined }
      else if (reason === 'cancel') drag.cancel()
      else window.dispatchEvent(new Event(reason))
      expect(drag.draft.value).toBeNull()
      expect(drag.isPending.value).toBe(false)
      expect(release).toHaveBeenCalledOnce()
      await pointer(window, 'pointerup', 200)
      expect(commit).not.toHaveBeenCalled()
    },
  )
  it('其他指针不能接管、结束或取消这次拖动', async () => {
    const { handle, commit } = open()
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointermove', 200, 2)
    await pointer(window, 'pointerup', 200, 2)
    await pointer(window, 'pointercancel', 200, 2)
    expect(drag.isPending.value).toBe(true)
    expect(drag.draft.value).toBeNull()
    await pointer(window, 'pointerup', 200)
    expect(commit).toHaveBeenCalledOnce()
  })
  it.each(['busy', 'zero-width', 'zero-duration', 'right-button', 'secondary'])(
    '入口拒绝%s，不准备数据、不捕获指针', async reason => {
      const { handle, prepare } = open(original(), reason === 'zero-duration' ? 0 : 8, reason === 'zero-width' ? 0 : 800, reason !== 'busy')
      if (reason === 'secondary') {
        const event = new MouseEvent('pointerdown', { bubbles: true, button: 0 })
        Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: false } })
        handle('move').dispatchEvent(event)
      } else await pointer(handle('move'), 'pointerdown', 100, 1, reason === 'right-button' ? { button: 2 } : {})
      expect(prepare).not.toHaveBeenCalled()
      expect(drag.isPending.value).toBe(false)
    },
  )
  it('超长字幕可以左移修正；右手柄从可见片尾裁剪，不静默清空文字', async () => {
    const { handle, commit } = open({ ...original(), start: 2, end: 10 })
    await pointer(handle('move'), 'pointerdown', 100)
    await pointer(window, 'pointerup', 0)
    expect(commit).toHaveBeenLastCalledWith('s1', { start: 1, end: 9 })
    await pointer(handle('end'), 'pointerdown', 100)
    await pointer(window, 'pointerup', 50)
    expect(commit).toHaveBeenLastCalledWith('s1', { start: 2, end: 7.5 })
  })
  it('已有不足0.1秒字幕不被强制拉长', async () => {
    const { handle, commit } = open({ ...original(), start: 1, end: 1.04 })
    await pointer(handle('end'), 'pointerdown', 100)
    await pointer(window, 'pointerup', 0)
    expect(commit).not.toHaveBeenCalled()
  })
})
