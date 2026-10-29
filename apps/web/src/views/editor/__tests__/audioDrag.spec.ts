import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { useAudioDrag } from '../useAudioDrag'
import type { AudioClip } from '@/shared/api/editorProjects'

let page: VueWrapper | undefined
let drag: ReturnType<typeof useAudioDrag>
let viewport: HTMLDivElement
afterEach(() => { page?.unmount(); viewport?.remove(); page = undefined; vi.restoreAllMocks() })

const original = (): AudioClip => ({ id: 'audio', assetId: 'music', name: '音乐', start: 20,
  duration: 100, sourceStart: 10, sourceEnd: 30, volume: .8 })

async function pointer(target: EventTarget, type: string, x: number, y = 200, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: id }, isPrimary: { value: true } })
  target.dispatchEvent(event)
  await flushPromises()
}

function open(clip = original(), clips = [clip], width = 1200, initialScroll = 300) {
  const commit = vi.fn<(clip: AudioClip) => void>()
  viewport = document.createElement('div')
  const timeline = document.createElement('div')
  viewport.append(timeline); document.body.append(viewport)
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 400, width: 300, top: 100, bottom: 300, height: 200 } as DOMRect)
  vi.spyOn(timeline, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect)
  let scrollLeft = initialScroll
  Object.defineProperties(viewport, {
    clientWidth: { value: 300 }, scrollWidth: { value: width },
    scrollLeft: { get: () => scrollLeft, set: value => { scrollLeft = Math.max(0, Math.min(width - 300, value)) } },
  })
  let now = 1000, frameNumber = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++frameNumber, callback); return frameNumber })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  async function tick(ms = 16) {
    now += ms
    const scheduled = [...frames.values()]; frames.clear()
    for (const callback of scheduled) callback(now)
    await flushPromises()
  }
  page = mount(defineComponent({
    setup() {
      drag = useAudioDrag({ canStart: () => true, getTimeline: () => timeline, getScrollContainer: () => viewport,
        getDuration: () => 120, getClips: () => clips, prepare: () => clip, commit })
      return { drag: reactive(drag) }
    },
    template: `<div><button v-for="mode in ['move', 'start', 'end']" :class="mode" @pointerdown="drag.start($event, mode, 'audio')"></button></div>`,
  }))
  const release = vi.fn<() => void>()
  for (const button of page.findAll('button')) Object.defineProperties(button.element, {
    setPointerCapture: { value: () => {} }, hasPointerCapture: { value: () => true }, releasePointerCapture: { value: release },
  })
  return { commit, tick, frames, release, button: (mode = 'move') => page!.get(`.${mode}`).element }
}

describe('音频拖拽边缘滚动', () => {
  it('鼠标停在右边缘仍按RAF推进，草稿包含实际scrollLeft差，松手只提交一次', async () => {
    const { button, tick, frames, commit } = open()
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 390)
    expect(drag.draft.value!.start).toBe(39)
    await tick(); expect(viewport.scrollLeft).toBeCloseTo(307.2)
    expect(drag.draft.value!.start).toBeCloseTo(39.72)
    await tick(); expect(drag.draft.value!.start).toBeCloseTo(40.44)
    expect(commit).not.toHaveBeenCalled()
    await pointer(window, 'pointerup', 390)
    expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: 40.44, sourceStart: 10, sourceEnd: 30, volume: .8 }))
    expect(frames.size).toBe(0); expect(drag.isPending.value).toBe(false)
    expect(drag.consumeClick()).toBe(true); expect(drag.consumeClick()).toBe(false)
  })
  it('左边缘按负滚动量更新；离开边缘或垂直范围停止，不取消手势', async () => {
    const { button, tick, frames } = open()
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 110)
    await tick(); expect(viewport.scrollLeft).toBeCloseTo(292.8)
    expect(drag.draft.value!.start).toBeCloseTo(10.28)
    await pointer(window, 'pointermove', 250)
    expect(frames.size).toBe(0); expect(drag.isPending.value).toBe(true)
    const stopped = viewport.scrollLeft
    await tick(); expect(viewport.scrollLeft).toBe(stopped)
    await pointer(window, 'pointermove', 390, 50)
    expect(frames.size).toBe(0)
    await pointer(window, 'pointermove', 390, 200)
    expect(frames.size).toBe(1)
  })
  it.each(['start', 'end'] as const)('%s裁剪也支持自动滚动，保留源边界与原音量', async mode => {
    const { button, tick, commit } = open()
    const x = mode === 'start' ? 110 : 390
    await pointer(button(mode), 'pointerdown', 200)
    await pointer(window, 'pointermove', x)
    await tick()
    const result = drag.draft.value!
    expect(result.volume).toBe(.8)
    expect(result.start).toBeCloseTo(mode === 'start' ? 10.28 : 20)
    expect(result.sourceStart).toBeCloseTo(mode === 'start' ? .28 : 10)
    expect(result.sourceEnd).toBeCloseTo(mode === 'start' ? 30 : 49.72)
    expect(result.start + result.sourceEnd - result.sourceStart).toBeCloseTo(mode === 'start' ? 40 : 59.72)
    await pointer(window, 'pointerup', x)
    expect(commit).toHaveBeenCalledOnce()
  })
  it('本时间线手动滚动同步草稿，不结束拖拽；其它区域滚动仍取消', async () => {
    const { button, commit } = open()
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 220)
    viewport.scrollLeft = 350
    viewport.dispatchEvent(new Event('scroll')); await flushPromises()
    expect(drag.draft.value!.start).toBe(27)
    expect(drag.isPending.value).toBe(true)
    document.body.dispatchEvent(new Event('scroll')); await flushPromises()
    expect(drag.isPending.value).toBe(false); expect(commit).not.toHaveBeenCalled()
  })
  it('边缘点击和不足5px抖动不滚动、不编辑；手动滚动也不激活点击', async () => {
    const { button, frames, tick, commit } = open()
    await pointer(button(), 'pointerdown', 390)
    await pointer(window, 'pointermove', 393)
    viewport.scrollLeft = 350; viewport.dispatchEvent(new Event('scroll'))
    await tick()
    expect(drag.draft.value).toBeNull(); expect(frames.size).toBe(0)
    await pointer(window, 'pointerup', 393)
    expect(commit).not.toHaveBeenCalled(); expect(drag.consumeClick()).toBe(false)
  })
  it.each([0, 900])('滚动到%s边界后停止RAF，不越出滚动范围', async initial => {
    const { button, tick, frames } = open(original(), [original()], 1200, initial)
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', initial === 0 ? 110 : 390)
    await tick()
    expect(viewport.scrollLeft).toBe(initial); expect(frames.size).toBe(0)
  })
  it('没有横向溢出时只普通拖动；其他指针不接管', async () => {
    const { button, tick, frames } = open(original(), [original()], 300, 0)
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 390, 200, 2)
    expect(drag.draft.value).toBeNull()
    await pointer(window, 'pointermove', 390)
    await tick()
    expect(viewport.scrollLeft).toBe(0); expect(frames.size).toBe(0)
  })
  it('速度随边缘接近程度增加，以帧时间计算并限制单次大跨度', async () => {
    const { button, tick } = open()
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 370)
    await tick(20); expect(viewport.scrollLeft).toBeCloseTo(303) // 150px/s × 20ms。
    await pointer(window, 'pointermove', 400)
    await tick(20); expect(viewport.scrollLeft).toBeCloseTo(315) // 600px/s × 20ms。
    await tick(5000); expect(viewport.scrollLeft).toBeCloseTo(345) // 掉帧单次最多50ms。
  })
  it.each([0, -1])('首帧时间差%s不误判到头，继续下一帧且不反向滚动', async elapsed => {
    const { button, tick, frames } = open()
    await pointer(button(), 'pointerdown', 200)
    await pointer(window, 'pointermove', 390)
    await tick(elapsed)
    expect(viewport.scrollLeft).toBe(300)
    expect(frames.size).toBe(1)
    await tick(16)
    expect(viewport.scrollLeft).toBeGreaterThan(300)
  })
  it.each(['move', 'start', 'end'] as const)('%s滚动后仍不跨越邻居或源范围，不改变别的片段', async mode => {
    const clip = original()
    const clips = [{ ...clip, id: 'before', start: 0, sourceStart: 0, sourceEnd: 15 }, clip,
      { ...clip, id: 'after', start: 45, sourceStart: 0, sourceEnd: 10 }]
    const before = structuredClone(clips)
    const { button, tick } = open(clip, clips)
    await pointer(button(mode), 'pointerdown', 200)
    await pointer(window, 'pointermove', mode === 'start' ? 100 : 400)
    for (let i = 0; i < 20; i++) await tick(50)
    const next = drag.draft.value!
    expect(next.start).toBeGreaterThanOrEqual(15)
    expect(next.start + next.sourceEnd - next.sourceStart).toBeLessThanOrEqual(45)
    expect(next.sourceStart).toBeGreaterThanOrEqual(0)
    expect(next.sourceEnd).toBeLessThanOrEqual(clip.duration)
    expect(next.sourceEnd - next.sourceStart).toBeGreaterThanOrEqual(.1)
    expect(clips).toEqual(before)
  })
  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'cancel', 'unmount'] as const)('%s丢弃草稿并停止RAF，不提交；后续事件无效', async reason => {
    const { button, tick, frames, commit, release } = open()
    const target = button()
    await pointer(target, 'pointerdown', 200)
    await pointer(window, 'pointermove', 390); await tick()
    if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    else if (reason === 'pointercancel') await pointer(window, 'pointercancel', 390)
    else if (reason === 'lostpointercapture') await pointer(target, 'lostpointercapture', 390)
    else if (reason === 'cancel') drag.cancel()
    else if (reason === 'unmount') { page!.unmount(); page = undefined }
    else window.dispatchEvent(new Event(reason))
    await flushPromises()
    expect(frames.size).toBe(0); expect(drag.isPending.value).toBe(false)
    expect(drag.draft.value).toBeNull(); expect(commit).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
    const stopped = viewport.scrollLeft
    await pointer(window, 'pointermove', 400); await pointer(window, 'pointerup', 400); await tick()
    expect(viewport.scrollLeft).toBe(stopped); expect(commit).not.toHaveBeenCalled()
  })
})
