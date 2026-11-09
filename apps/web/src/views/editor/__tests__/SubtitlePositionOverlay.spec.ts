import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import SubtitlePositionOverlay from '../SubtitlePositionOverlay.vue'

let page: VueWrapper | undefined
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '', measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => { page?.unmount(); vi.restoreAllMocks() })
function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y })
  target.dispatchEvent(event)
}
function open(width: number) {
  page = mount(SubtitlePositionOverlay, { props: { width: 960, height: 540, time: 1,
    subtitles: [{ id: 's', text: '咖啡', start: 0, end: 3, fontSize: 36, color: '#ffffff', position: { x: .25, y: .4 } }] } })
  vi.spyOn(page.get('.subtitle-position-overlay').element, 'getBoundingClientRect').mockReturnValue({ width, height: width * 9 / 16 } as DOMRect)
  const button = page.get('button').element
  Object.assign(button, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() })
  return button
}
it('不同预览尺寸使用相同画面比例，松手前只有草稿，松手一次提交并限制画面边界', () => {
  for (const width of [480, 960]) {
    const button = open(width)
    pointer(button, 'pointerdown', 100, 100)
    pointer(window, 'pointermove', 100 + width * .1, 100 - width * 9 / 16 * .1)
    expect(page!.emitted('commit')).toBeUndefined()
    pointer(window, 'pointerup', 100 + width * .1, 100 - width * 9 / 16 * .1)
    const [id, position] = page!.emitted('commit')![0]! as [string, { x: number; y: number }]
    expect(id).toBe('s'); expect(position.x).toBeCloseTo(.35); expect(position.y).toBeCloseTo(.3)
    const drafts = page!.emitted('draft')!
    expect(drafts[drafts.length - 1]).toEqual([null])
    pointer(button, 'pointerdown', 100, 100)
    pointer(window, 'pointermove', -1000, -1000)
    pointer(window, 'pointerup', -1000, -1000)
    expect(page!.emitted('commit')![1]).toEqual(['s', { x: 0, y: 0 }])
    page!.unmount()
  }
})
it('普通点击和Esc取消不提交位置，取消后不再响应旧指针', () => {
  const button = open(480)
  pointer(button, 'pointerdown', 100, 100); pointer(window, 'pointerup', 100, 100)
  expect(page!.emitted('commit')).toBeUndefined()
  pointer(button, 'pointerdown', 100, 100); pointer(window, 'pointermove', 150, 130)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  const count = page!.emitted('draft')!.length
  pointer(window, 'pointermove', 200, 150); pointer(window, 'pointerup', 200, 150)
  expect(page!.emitted('draft')).toHaveLength(count)
  const drafts = page!.emitted('draft')!
  expect(drafts[drafts.length - 1]).toEqual([null])
  expect(page!.emitted('commit')).toBeUndefined()
})
